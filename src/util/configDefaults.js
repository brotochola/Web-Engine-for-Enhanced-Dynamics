/**
 * Default configuration values for the game engine
 * Single source of truth for all config settings across the engine
 */

import { BOX2D_MAX_WORKERS as SIM_MAX_WORKERS, PHYSICS_SIM_DEFAULTS as SIM } from '../box2d/physicsConfig.js';
import { BOX2D_MEMORY_MB_DEFAULT } from '../box2d/box2dMemory.js';

// ============================================================================
// ENUMS
// ============================================================================

/**
 * Max vertices on a convex Collider polygon (Box2D B2_MAX_POLYGON_VERTICES).
 * Changing this affects Collider SAB size even if you use fewer verts.
 */
export const MAX_POLYGON_VERTICES = 8;

/** Collider shapes — Box=0, Circle=1, Polygon=2 (WASM C / Box2D language). */
export {
  ShapeType,
  Box2dBodyType,
  STATE_CHANNELS,
} from '../box2d/box2dConstants.js';

/**
 * Blend modes a layer can draw with (layer.blendMode, layer.containerBlendMode, config blendMode and
 * shader.containerBlend). Only the modes this build draws: Pixi's advanced modes (overlay, darken, difference ...) are not
 * registered here and drew as normal, so they were dropped (DBG-2, the owner's call of 2026-11-18).
 * Numeric values stored directly in the Layer config SAB (Uint8); indices match Layer._BLEND_MODE_STRINGS.
 * @readonly
 * @enum {number}
 */
export const BLEND_MODES = Object.freeze({
  NORMAL: 0,
  ADD: 1,
  MULTIPLY: 2,
  SCREEN: 3,
  ERASE: 4,
  NORMAL_NPM: 5,
  ADD_NPM: 6,
  SCREEN_NPM: 7,
  NONE: 8,
  MIN: 9,
  MAX: 10,
});

/**
 * How a shader layer builds its density RT (pass 1 before the look fragment).
 * Int values — stored in layer metadata / compared on workers.
 * Config still accepts the old strings `'sprites'` / `'liquidFun'` at normalize.
 * @readonly
 * @enum {number}
 */
export const LAYER_DENSITY_SOURCE = Object.freeze({
  /** InstancedSpriteBatch + atlas kernels (default). */
  SPRITES: 0,
  /** Procedural soft disks from LiquidFun HEAP pose (no type-7 sprite queue). */
  LIQUID_FUN: 1,
});

/**
 * What a compute layer packs into GPU storage (not the look vertex shader).
 * Int values. Config still accepts `'box2dBodies'` / `'liquidFun'` at normalize.
 * @readonly
 * @enum {number}
 */
export const LAYER_COMPUTE_SOURCE = Object.freeze({
  /** Colliders whose layerMask includes this layer: pose/vel + box/circle/polygon verts. */
  BOX2D_BODIES: 0,
  /** Layer particles (LiquidFun HEAP + CPU ParticleEmitter) packed into the engine `particles` SSBO. */
  LIQUID_FUN: 1,
});

/**
 * How a layer consumes subscribed particles/colliders.
 * Cached in Layer config SAB (`Uint8` per id).
 * @readonly
 * @enum {number}
 */
export const LAYER_FEEDER_KIND = Object.freeze({
  NONE: 0,
  BUILTIN: 1,
  SPRITES: 2,
  DENSITY: 3,
  COMPUTE: 4,
  MESH: 5,
});

/**
 * Layer content / pipeline kind. Scene config: `kind: LAYER_KIND.TILEMAP` (value is `'tilemap'`).
 * @readonly
 * @enum {string}
 */
export const LAYER_KIND = Object.freeze({
  SPRITES: 'sprites',
  COVER: 'cover',
  STATIC: 'static',
  TILING: 'tiling',
  TILEMAP: 'tilemap',
  DENSITY: 'density',
  COMPUTE: 'compute',
  MESH: 'mesh',
  /** Particles computed in the vertex shader (ParticleEmitter.emitGpu). No render queue: rings per writer thread. */
  GPU_PARTICLES: 'gpuParticles',
  /**
   * DX-POST: a pass over the whole frame. Its shader is a look whose uTexture is everything drawn under it; several
   * SCREEN layers chain in zIndex order. They draw over every other layer. No render queue.
   */
  SCREEN: 'screen',
  DECALS: 'decals',
  SHADOWS: 'shadows',
  LIGHTING: 'lighting',
});

const SCENERY_KIND_SET = new Set([
  LAYER_KIND.COVER,
  LAYER_KIND.STATIC,
  LAYER_KIND.TILING,
  LAYER_KIND.TILEMAP,
]);

const SKIP_SUBSCRIBE_KIND_SET = new Set([
  LAYER_KIND.GPU_PARTICLES,
  LAYER_KIND.SCREEN,
  LAYER_KIND.COVER,
  LAYER_KIND.STATIC,
  LAYER_KIND.TILING,
  LAYER_KIND.TILEMAP,
  LAYER_KIND.DECALS,
  LAYER_KIND.SHADOWS,
  LAYER_KIND.LIGHTING,
]);

/** @param {string|null|undefined} kind */
export function isSceneryKind(kind) {
  return SCENERY_KIND_SET.has(kind);
}

/** @param {string|null|undefined} kind */
export function isSkipSubscribeKind(kind) {
  return SKIP_SUBSCRIBE_KIND_SET.has(kind);
}

/**
 * `Layer.resolveSubscriptions` kind.
 * @readonly
 * @enum {number}
 */
export const LAYER_SUBSCRIBE_KIND = Object.freeze({
  PARTICLE: 0,
  GAME_OBJECT: 1,
});

/** Default GPU/CPU body cap for BOX2D_BODIES compute layers. */
export const COMPUTE_LAYER_DEFAULT_MAX_BODIES = 512;
/** Default GPU particle cap when `shader.source` is LIQUID_FUN and `maxParticles` is omitted. */
export const COMPUTE_LAYER_DEFAULT_MAX_PARTICLES = 4096;
/** Engine-owned Body.flags bit: RigidBody.static. Bit 0 and others are shader-defined. */
export const COMPUTE_FLAG_STATIC = 2;
/** Engine-owned Body.flags bit: motion-sweep ghost (shader occupancy). */
export const COMPUTE_FLAG_SWEEP = 4;

/**
 * Soft-disk falloff for `LAYER_DENSITY_SOURCE.LIQUID_FUN` splat kernels.
 * Int values. Config still accepts `'quadratic'` / `'smoothstep'` / `'gaussian'`.
 * @readonly
 * @enum {number}
 */
export const LAYER_SPLAT_FALLOFF = Object.freeze({
  /** alpha = max(0, 1 - d*d) where d is normalized radius in [0,1]. Default / v1 active. */
  QUADRATIC: 0,
  /** alpha = 1 - smoothstep(0, 1, d). Reserved — falls back to quadratic until wired. */
  SMOOTHSTEP: 1,
  /** alpha = exp(-4 * d*d). Reserved — falls back to quadratic until wired. */
  GAUSSIAN: 2,
});

/**
 * Pixi v8 TextureSource.scaleMode for low-res layer RT upsample (displaySprite stretch).
 * Not MSAA / FXAA — only bilinear vs nearest when sampling the RT.
 * Int values. Pixi string is `Layer._SCALE_MODE_STRINGS[id]` at RT create.
 * @readonly
 * @enum {number}
 */
export const LAYER_SCALE_MODE = Object.freeze({
  /** Soft bilinear upsample (default; good for soft fluid looks at resolution < 1). */
  LINEAR: 0,
  /** Crisp / blocky upsample. */
  NEAREST: 1,
});

/**
 * Sprite atlas tiling. `repeatX/Y` is always the world-px period (0 = stretch).
 * WORLD locks the wallpaper to the scene; LOCAL freezes a crop on the quad (rotates with it).
 * GPU packs mode in the sign of `aInstTileInv` (positive WORLD, negative LOCAL, 0 stretch).
 * @readonly
 * @enum {number}
 */
export const SPRITE_TILE_MODE = Object.freeze({
  STRETCH: 0,
  WORLD: 1,
  LOCAL: 2,
});

/**
 * Built-in pipeline layers. Same shape as scene config.layers entries.
 * ySorting is false for all built-in layers; entities gets overridden
 * at runtime by the scene's renderer.ySort config.
 * Scenery (cover / tiling / tilemap) is scene-owned — not listed here.
 * @readonly
 */
export const DEFAULT_LAYERS = Object.freeze({
  decals: {
    zIndex: 1,
    blendMode: BLEND_MODES.NORMAL,
    ySorting: false,
    kind: LAYER_KIND.DECALS,
  },
  castedShadows: {
    zIndex: 2,
    blendMode: BLEND_MODES.MULTIPLY,
    ySorting: false,
    kind: LAYER_KIND.SHADOWS,
  },
  entities: {
    zIndex: 3,
    blendMode: BLEND_MODES.NORMAL,
    ySorting: false,
    kind: LAYER_KIND.SPRITES,
  },
  lighting: {
    zIndex: 4,
    blendMode: BLEND_MODES.MULTIPLY,
    ySorting: false,
    kind: LAYER_KIND.LIGHTING,
  },
  // ADD bloom mesh. Not a sprite queue. z starts above lighting so multiply does not crush it.
  lightGlows: {
    zIndex: 5,
    blendMode: BLEND_MODES.ADD,
    ySorting: false,
    kind: LAYER_KIND.LIGHTING,
  },
});

/**
 * Camera / view styles for particle (and future entity) rendering.
 * @readonly
 * @enum {number}
 */
export const CAMERA_TYPES = Object.freeze({
  /** Top-down / isometric: Z offsets screen Y */
  TOPDOWN: 0,
  /** Zenithal (bird's-eye): Z affects scale (and optionally alpha) */
  ZENITHAL: 1,
});

// ============================================================================
// ASSETS DEFAULTS (BigAtlas generation)
// ============================================================================

export const ASSETS_DEFAULTS = Object.freeze({
  /**
   * The twin page's format (src/render/twinTexel.js). 'auto' (E-519): by the maps the sheets bring, 'normalOnly' (2 bytes
   * a texel, the same picture) where every sheet with maps brings a normal map alone, 'heightAndNormal' otherwise:
   * 'heightOnly' would halve a page of height or relief maps alone too, but the G-buffer pays for its Sobel (E-519). The
   * others force one (E-497): 'heightAndNormal' RGBA8, a height and a normal a texel; 'heightOnly' heights alone, 2 bytes a
   * texel, normals from the shader's Sobel (heightAndNormal when a sheet brings more); 'normalOnly' normals alone
   * (heightAndNormal when a sheet brings a height or relief map).
   */
  twinFormat: 'auto',
  /**
   * Maximum atlas width in pixels (GPU texture limit). Past 4096 a scene asks for more than some mobile and older GPUs
   * hold (their textures stop at 4096 a side); the packer never goes past this, so it is the scene's choice.
   */
  maxAtlasWidth: 4096,
  /** Maximum atlas height in pixels (GPU texture limit; past 4096, as maxAtlasWidth says). */
  maxAtlasHeight: 4096,
  /** Trim transparent pixels from individual images to save atlas space */
  trimImages: true,
  /** Alpha threshold for trimming (pixels with alpha <= this are trimmed) */
  trimAlphaThreshold: 0,
  /** Padding between packed sprites (prevents texture bleeding) */
  atlasPadding: 2,
  /** Bin-pack heuristic: best-short-side | best-long-side | best-area */
  heuristic: 'best-short-side',
  /** SST-6: a packed atlas kept in Cache Storage by a hash of its inputs, loaded from there next time; false packs each load */
  atlasCache: true,
});

// ============================================================================
// TOP-LEVEL DEFAULTS
// ============================================================================

export const SCENE_DEFAULTS = Object.freeze({
  gravity: Object.freeze({ x: 0, y: 0 }),
  worldWidth: 1000,
  worldHeight: 1000,
  seed: 1,
  /**
   * 'auto' = Uint16 entity ids while the scene's pools hold at most 65535 entities, Uint32 past that (the
   * engine decides when the scene is built). 16 or 32 forces one: 16 = max 65535, 32 = Uint32 lists (max 1048575).
   */
  entityIdWidth: 'auto',
  /**
   * When true, Scene.init does not start the main rAF loop or worker loops.
   * Drive simulation with scene.stepFrame(dtMs) / stepFrames(n, dtMs).
   */
  manualStep: false,
});

// ============================================================================
// ENGINE DEFAULTS (GameEngine constructor)
// ============================================================================

export const ENGINE_DEFAULTS = Object.freeze({
  autoResize: false,
  preventContextMenu: true,
  preventDefaultKeys: true,
  injectStyles: true,
  transitionCooldown: 100,
  /** Enable DebugUI overlay. Distinct from Scene.config.debug (DEBUG_DEFAULTS object). */
  debug: false,
  resizeDebounceMs: 150,
  /** Keep presenting to the canvas while the document is hidden. Default off: skip swapchain present. */
  presentWhenHidden: false,
  // isolationServiceWorker has no fixed default: defaultIsolationServiceWorker() in
  // util/crossOriginIsolation.js (next to the page for bundles, the site root from source).
});

// ============================================================================
// PHYSICS DEFAULTS
// ============================================================================

/** Box2D `B2_MAX_WORKERS`. Scene `physics.numberOfPhysicsWorkers` clamps to this. */
export const BOX2D_MAX_WORKERS = SIM_MAX_WORKERS;

export const PHYSICS_DEFAULTS = Object.freeze({
  /**
   * E-198: physics waits for the logic workers to finish this vsync's frame before it steps (up to the frame less its
   * own step and room for pre-render and Pixi), so the forces and teleports logic wrote are stepped the same vsync,
   * not the next: a frame less from an input to the screen. A wait that times out turns the waits off for two seconds.
   */
  waitForLogic: true,
  /**
   * Default true. false = do not create box2dWasm.js; Transform pose binds to a Weed SAB.
   * RigidBody vel, Collider, Joint, LiquidFun, and Box2d query/explode APIs need true.
   */
  enabled: true,
  // The simulation values come from src/box2d/physicsConfigImpl.js, which the
  // classic physics host loads as well (review N-15).
  /** Solver steps per physics tick (maps to Box2D world.step subStep). */
  subStepCount: SIM.subStepCount,
  /** Soft contact spring frequency (Hz) → b2WorldDef.contactHertz. */
  contactHertz: SIM.contactHertz,
  /** Soft contact damping ratio ζ → b2WorldDef.contactDampingRatio. */
  contactDampingRatio: SIM.contactDampingRatio,
  maxJoints: 0,
  /** Global ColliderFixture pool size for the whole scene (not per body). 0 = off. */
  maxFixturePoolSize: 0,
  /** Global chain-point arena for the whole scene. 0 = off. */
  maxChainPoints: 0,
  /** Gravity (px/s²). */
  gravity: SIM.gravity,
  /** Pixels treated as 1 meter for Box2D scale-dependent thresholds. */
  lengthUnitsPerMeter: SIM.lengthUnitsPerMeter,
  /** Overlap push speed cap (px/s). */
  contactSpeed: SIM.contactSpeed,
  /** Hard linear speed clamp (px/s). */
  maximumLinearSpeed: SIM.maximumLinearSpeed,
  /** Box2D solver workers, including the physics worker. Clamped to BOX2D_MAX_WORKERS. */
  numberOfPhysicsWorkers: SIM.numberOfPhysicsWorkers,
  /**
   * SPMC contact/sensor/hit event ring capacity. 'auto' (default, N-478) sizes it from the scene's
   * body pools (4x bodies, rounded up, 8192 floor) when any entity has CollisionListener, or 256 without one.
   */
  contactRingCapacity: SIM.contactRingCapacity,
  /** MPSC SET_TRANSFORM/VEL/ROT ring. Boot-time only; dense teleports need large. */
  commandRingCapacity: SIM.commandRingCapacity,
  /** Master switch: maps to b2World_EnableSleeping. When false, Box2D never sleeps dynamics. */
  sleeping: SIM.sleeping,
  /** Min relative approach speed (px/s) to emit a Collider.enableHitEvents contact-hit. 0 = Box2D default. */
  hitEventThreshold: SIM.hitEventThreshold,
  /**
   * E-322: every this many physics steps (30 by default; 0 = never), at the start of the step, Box2D puts its awake
   * bodies back in body id order, and in the next few steps its contacts in body order, which sleeping and waking
   * scramble. Results are the same bit for bit; the step reads memory in order. The reorder runs on the physics
   * workers: at 38 000 awake bodies about 1.3 ms in its first step and 0.5 ms in each of the next four. Changes apply at
   * once (Scene.updatePhysicsConfig).
   */
  awakeReorderInterval: SIM.awakeReorderInterval,
  stepSpin: SIM.stepSpin,
  noLimitFPS: false,
  fixedFps: 0,
  /**
   * Box2D's memory in MB, whole, 16..2048. Read once, when the physics worker starts; committed up
   * front and never grown. Size it from the memory panel's Box2D peak.
   */
  wasmMemoryMB: BOX2D_MEMORY_MB_DEFAULT,
  /** LiquidFun particle system; each key is documented in physicsConfigImpl.js. */
  liquidFun: SIM.liquidFun,
});

// ============================================================================
// SPATIAL DEFAULTS (Spatial Hashing Grid)
// ============================================================================

export const SPATIAL_DEFAULTS = Object.freeze({
  cellSize: 128,
  // Cap neighbor list length (and SAB size: N * (1+maxNeighbors) * 2 bytes).
  // Dense flocks may need 512–1024; most scenes are fine at 128–256.
  maxNeighbors: 128,
  maxEntitiesPerCell: 64,
  numberOfSpatialWorkers: 1,
  rowsPerBlock: 2,
  /**
   * E-328: when a spatial worker's frame starts. 'vsync': on the vsync, with every other worker. 'logicDone': once the
   * logic workers' frame of this vsync has ended (the frame chain's bell), so the neighbour search runs while logic leaves
   * the cores free; it starts on the vsync when its own step would not fit in the frame after logic's, and after a late
   * logic at the latest at the frame's end less its step. An array gives one per spatial worker (`['vsync', 'logicDone']`:
   * the second waits); a worker past its end starts on the vsync. With several spatial workers, a worker's rows read the
   * other's cells as that worker last wrote them, up to a frame old (the lists are 2 to 16 frames old when logic reads
   * them anyway).
   */
  startOn: 'vsync',
  noLimitFPS: false,
  fixedFps: 0,
  /**
   * Fraction of visualRange used as Verlet skin for neighbor reuse.
   * 0 = off (rebuild every frame; search radius = visualRange).
   * >0 = search at visualRange + 2*skin, reuse while |ΔA| ≤ skin, re-filter published set each frame.
   */
  neighborReuseSkin: 0.04,
  /** Max frames a Verlet candidate list may be reused before forced rebuild. */
  neighborReuseMaxFrames: 15,
  /**
   * Full candidate rebuild every N frames, staggered by entity index.
   * 1 = every frame (off). >1 amortizes cell-walk like logic tickInterval.
   */
  neighborTickInterval: 1,
  /**
   * E-476: with neighborTickInterval > 1 and logic.staggeredUpdates, a class whose logic ticks every T frames gets its
   * list before one of its ticks, every P frames (P the smallest multiple of T not under neighborTickInterval); a period
   * holds P / T of a slot's ticks. 'idBlocks' (default): the k-th of P / T contiguous blocks of the class's slots before
   * its k-th tick, so every frame refreshes about 1/P of the class; and a list kept past neighborReuseMaxFrames (an entity
   * that did not move) is rebuilt on its own refresh frame, not on the frame it reaches the cap (lists built together
   * reach it together), so it may stand up to a refresh period past the cap. 'none': before the first, so the class's
   * whole refresh lands on T frames of every P (Predator's civilians: 4 heavy frames of 16, its spatial p99 16 ms against
   * 7 spread, and its capacity crowd 1.6 against 2.4). Lists are as fresh at their tick either way.
   */
  neighborRefreshSpread: 'idBlocks',
  /**
   * The WASM candidate gather walks each frame's rebuild batch in home-cell order: the same
   * neighbours, with the cells each entity walks still in cache (E-81: +21.7 % on a frame that
   * rebuilds every list). Needs the WASM gather.
   */
  gatherCellOrder: true,
  /**
   * Particle worker writes Grid.cellSleepingData each frame (Sleep Cells overlay).
   * Production spatial does not read it. Off skips that full-grid scan.
   */
  cellSleeping: false,
});

// ============================================================================
// WASM KERNEL DEFAULTS
// ============================================================================

/**
 * WebAssembly kernels (E-76). The engine's kernels run only in WebAssembly: their JavaScript copies left src/
 * (close-out group B; tests/reference/ keeps them for the parity tests), except where a kernel cannot take a
 * configuration (the bullet tick and the visibility gather when the spatial grid is not in the engine block). Each
 * switch here picks between two exports of one kernel: the float32 pass, faster within its stated tolerance, or the
 * double one. Benches flip a switch with `?wasmOff=<name>` to time both in one build.
 */
export const WASM_DEFAULTS = Object.freeze({
  /**
   * The particle integrate (the particleIntegrate kernel, E-79, ParticleComponent in a WebAssembly.Memory) in float32, four particles per f32x4 where the loop allows it (`integrate_batch_f32x4`, the
   * float32 pass): positions, velocities, the alpha, scale and tint lerps and the sine and cosine of a turning
   * particle in float32, within a stated tolerance; lifetimes, deaths and the free list exact. false: the double
   * integrate (`integrate_batch`), the state of the JS integrate it replaced bit for bit.
   */
  particleIntegrateF32: true,
  /**
   * The particle list build's (the particleLists kernel, E-80: the active and visible lists in that memory) screen test
   * in float32, four particles per f32x4 (`build_lists_f32x4`, the float32 pass):
   * a particle within a few float32 steps of the culling box's edge (which has the cull margin around the view)
   * can land on the other side. false: the double test (`build_lists`), the flags of the JS build it replaced bit
   * for bit.
   */
  particleListsF32: true,
  /**
   * The sway in float32, four skew decorations per f32x4 (`sway_decorations_f32x4`, the float32 pass): a sway
   * rotation within 2^-21 · (1 + |amplitude|) · (1 + |base rotation|) of the double one (1.2e-6 for Predator's
   * grass); buckets, impulse phases and modes exact. false: the double sway (`sway_decorations`), the JS
   * sway's bits.
   */
  decorationSwayF32: true,
  /**
   * The sweep's float32 export (Chrome's pick: edge terms and box tests in float32, within 1e-4 of each
   * vertex's distance from the light); false runs its double SIMD export instead.
   */
  visibilitySweepF32: true,
  /**
   * OL-11: with lighting.walls, a lamp's row for the light pass written by the sweep's kernel from the polygon it just
   * left (the same row bit for bit, a quarter of the time); false writes every row in JavaScript, as a lamp with a
   * compound solid in reach always is.
   */
  wallRow: true,
});

// ============================================================================
// PARTICLE DEFAULTS
// ============================================================================

/**
 * Particle over-life ease ids (u8). No sine — keep hot path cheap.
 * @readonly
 * @enum {number}
 */
export const PARTICLE_EASE = Object.freeze({
  LERP: 0,
  QUAD_IN: 1,
  QUAD_OUT: 2,
  QUAD_INOUT: 3,
  CUBIC_IN: 4,
  CUBIC_OUT: 5,
  CUBIC_INOUT: 6,
  EXPO_IN: 7,
  EXPO_OUT: 8,
  EXPO_INOUT: 9,
  BACK_IN: 10,
  BACK_OUT: 11,
  BACK_INOUT: 12,
  BOUNCE_OUT: 13,
});

export const PARTICLE_DEFAULTS = Object.freeze({
  maxParticles: 0,
  noLimitFPS: false,
  fixedFps: 0,
  decals: false,
  decalsTileSize: 256,
  decalsResolution: 0.5,
  /** Expo ease LUT samples (built once at module load in particleTween). 256 ≈ 1e-4 error. */
  expoLutSize: 256,
  /** Grass sway: 0 keeps Math.sin per decoration. 32 or 100 uses the frequency grid. */
  swayFrequencyBuckets: 0,
  /** Zenithal projection curve (scene-level). Used when viewMode === ZENITHAL. */
  zenithalMaxHeight: 50,
  zenithalScaleFactor: 0.5,
  zenithalAlphaFade: 0,
});

/**
 * The zenithal curve's height for a scene's particle config. Pre-render scales
 * and fades by height / this and the particle-light splat fades by it, so 0 or
 * a negative would divide by zero: it takes the default, in both workers.
 * @param {{ zenithalMaxHeight?: number }|null|undefined} particleConfig
 * @returns {number}
 */
export function resolveZenithalMaxHeight(particleConfig) {
  const h = particleConfig ? particleConfig.zenithalMaxHeight : undefined;
  return h > 0 ? h : PARTICLE_DEFAULTS.zenithalMaxHeight;
}

// ============================================================================
// DECORATION DEFAULTS
// ============================================================================

export const DECORATION_DEFAULTS = Object.freeze({
  maxDecorations: 0,
  /** Max decorations attached per GameObject (Uint8 count, hard max 255) */
  maxAttachedDecorationsPerEntity: 32,
  /** Recalc decoration sway every N frames (1 = every frame). */
  swayDecimation: 1,
});

/** Composite Y-sort: `worldY * DECORATION_Y_SORT_SCALE + innerZ` (entities, decorations, bullets, particles on ENTITIES layer). */
export const DECORATION_Y_SORT_SCALE = 128;
/** Signed decoration sub-layer; reserve the top-most slot for light glow. */
export const DECORATION_INNER_Z_MAX = DECORATION_Y_SORT_SCALE - 2;
export const DECORATION_INNER_Z_MIN = -(DECORATION_Y_SORT_SCALE - 1);
/** Light glow (type 3) sort offset vs entity body at same foot Y; separate from DecorationPool and above child decorations. */
export const ENTITY_GLOW_SORT_BIAS = DECORATION_Y_SORT_SCALE - 1;
/**
 * Particles' sort offset inside their ground pixel row (CPU particles and GPU particle groups): in front of a
 * body whose feet are on the same row, behind its light glow.
 */
export const PARTICLE_SORT_BIAS = DECORATION_Y_SORT_SCALE >> 1;

// ============================================================================
// TWEEN DEFAULTS
// ============================================================================

export const TWEEN_DEFAULTS = Object.freeze({
  /** Shared tween slots for the scene. 0 = off. */
  maxTweens: 128,
});

// ============================================================================
// BULLET DEFAULTS
// ============================================================================

export const BULLET_DEFAULTS = Object.freeze({
  maxBullets: 0,
  maxImpactsPerFrame: 64,
});

// ============================================================================
// AUDIO DEFAULTS
// ============================================================================

export const AUDIO_DEFAULTS = Object.freeze({
  maxSlots: 128,
  mixGain: 0.5,
  masterVolume: 1.0,
  maxVoicesPerChannel: 128,
  channels: Object.freeze({
    main: Object.freeze({
      volume: 1,
      pan: 0,
      maxVoices: 32,
      compressor: Object.freeze({ threshold: 0.6, ratio: 4, attack: 0.01, release: 0.15 }),
    }),
  }),
  /** Master compressor, after the buses sum and before the master fader. */
  compressor: Object.freeze({ threshold: 0.85, ratio: 12, attack: 0.005, release: 0.12 }),
});

// ============================================================================
// LOGIC DEFAULTS
// ============================================================================

export const LOGIC_DEFAULTS = Object.freeze({
  numberOfLogicWorkers: 1,
  staggeredUpdates: false,
  noLimitFPS: false,
  fixedFps: 0,
  /** Entity messages each logic worker's inbox holds between two frames (sendTo / sendToEntity). */
  maxMessages: 4096,
  /**
   * E-219: each logic worker waits, at the start of its frame, for the main thread's frame of the same vsync (at most
   * an eighth of the frame and under a millisecond), so it reads the pointer events Chrome dispatched with it this
   * frame, not the next: a frame less from an input to the screen. Four waits in a row that run out turn the waits off
   * for two seconds.
   */
  waitForInput: true,
});

// ============================================================================
// RENDERER DEFAULTS
// ============================================================================

export const RENDERER_DEFAULTS = Object.freeze({
  /**
   * 'webgl', 'webgpu' or 'auto' (WebGPU where the browser gives an adapter and every look has a WGSL version). null
   * (unset, DX-BACKENDDEFAULT): WebGL, or WebGPU when the scene needs it (a layer with a compute shader, or a look shader
   * with only a WGSL version), said in one console line; the scene's init decides (resolveDefaultRendererBackend). Compute
   * layers require WebGPU: 'webgl' with one throws.
   */
  backend: null,
  noLimitFPS: false,
  fixedFps: 0,
  ySort: false,
  /** null = auto-size main render queue at SAB alloc from pools + Adobe piece bounds */
  maxVisibleRenderables: null,
  /**
   * DX-DEPTH (F5): each entity pixel's floor place corrects the painter (pixelDepth.js). null: on with an oblique camera
   * and maps (heights, normals or relief), faces, or walls whose light is drawn under the canvas's size (OL-14: the
   * light's edges need it, lighting.lightEdges), on WebGL and WebGPU; true or false forces it (true still needs one of
   * the three).
   */
  pixelDepth: null,
  maxDecalTileUploadsPerFrame: 32,
  /**
   * Pixi ImageSource mip chain for atlases/textures/tilesets. null: on with a linear atlas (E-204: zoomed out, a sprite
   * reads a small level, not level 0 scattered; Predator's people drew in half the GPU time at crowd 2.5, 2.48 -> 1.26 ms on
   * a Radeon iGPU), off with a nearest one (pixel art stays crisp and keeps its plain edges, E-378). true or false forces
   * it. The atlas takes a third more memory.
   */
  autoGenerateMipmaps: null,
  /**
   * E-204: with mip levels, the level the atlas is read at, against the one the GPU picks: -1 reads one level sharper
   * (Predator's people at crowd 2.5 on a Radeon iGPU: 3.73 ms of GPU a frame without mip levels, 1.26 at the GPU's own
   * level and blurred, 1.94 at -1 and close to the picture without them). 0 is the GPU's own level; -2 sharper still.
   */
  mipmapBias: -1,
  /** Sampler for the big atlas and loose textures. 'nearest' keeps binary PNG alpha. */
  atlasScaleMode: 'linear',
  /**
   * N-302: with atlasScaleMode 'nearest', where the pixel snap puts an axis-aligned sprite on the screen's pixel grid.
   * true (default): its corners, so sprites laid edge to edge (a floor of tiles) share their edges' pixels; at a
   * fractional zoom a sprite is then a pixel wider or narrower from place to place, and one that moves can change by a
   * pixel as it goes. false: its origin only, its size on screen kept, which at some fractional zooms (16 px pieces at
   * 1.2 or 1.45) leaves a column of background between neighbours every few sprites. A turned or sheared sprite snaps
   * its origin either way.
   */
  pixelSnapCorners: true,
  /**
   * E-198: when this vsync's render queue is not out yet as a frame starts, Pixi waits for it (up to the frame less
   * its own work) instead of drawing the one pre-render published a vsync earlier: a frame less from an input to the
   * screen. A wait that times out turns the waits off for two seconds. false draws the newest queue out at once.
   */
  waitForQueue: true,
  /**
   * Explicit MeshRenderer vertex arena (local x,y). 0 = off. Up to 65535 the vertex counts and
   * triangle indices are Uint16; past that they are Uint32, up to 1048576 (2^20). One mesh may
   * take the whole arena.
   */
  maxMeshVerts: 0,
  /** Explicit MeshRenderer index arena. 0 = convex fans only. Caps at 2^22 at either width. */
  maxMeshIndices: 0,
  /**
   * GPU particle layers with `sortWithEntities`: most places a frame where the entities batch is cut to draw a group
   * between its sprites (docs/guide/GPU_PARTICLES.md). Past it, the closest places merge.
   */
  maxPainterSplits: 32,
  /**
   * E-162: with pre-render's painter sort (ySort), a frame whose painter order moved sends each sprite's pose and its
   * row instead of all its terms in the new order (24 bytes a sprite instead of 60); the vertex shader reads the rest
   * from a texture (WebGL) or a storage buffer (WebGPU). false sends every frame in draw order. Past 2 796 202 rows on
   * WebGPU or 4 194 304 on WebGL (rendererBackend.indexedSpritesEnabled) the frames go in draw order.
   */
  indexedSprites: true,
  /**
   * E-201: keyed frames (the entity sprites' statics kept by key) drawn by queue row: each instance carries its queue row
   * and the vertex shader fetches its pose from the queue's own pose columns, uploaded as a texture on WebGL and (E-567) a
   * storage buffer on WebGPU, instead of a pose stream Pixi gathers in the painter's order. On by default (Predator: the
   * keyed pack's refills from beyond L2 -70 %, Pixi about -0.16 ms a frame); false keeps the stream.
   */
  keyedPosesByRow: true,
});

// ============================================================================
// LIGHTING DEFAULTS
// ============================================================================

/**
 * Sun/directional light defaults
 * The sun provides ambient light during daytime and casts parallel shadows
 * When sun intensity is high, point light shadows are suppressed (realistic behavior)
 */
export const SUN_DEFAULTS = Object.freeze({
  enabled: false,
  angle: 180,
  elevation: 45,
  intensity: 0.7,
  color: 0xffffff,
  shadowAlpha: 0.4,
  startHour: 12,
  /** Degrees the sun reaches at noon on a day cycle. 90 = overhead, walls get no sun then (faces). */
  maxElevation: 90,
  /**
   * DX-BARRIOS (Sun.skyLight): the share of the sun's light that comes from the sky and lights every surface whatever way it
   * faces (faces, sprites with normals); the rest depends on where a surface looks. 0 to 1.
   */
  skyLight: 0.4,
  shadowAngleOffset: Math.PI,
  /**
   * The longest a shadow gets, in heights of what casts it (2: twice as long as it is tall); otherwise the length follows
   * the sun's elevation (Sun.shadowLengthRatio).
   */
  shadowMaxLengthRatio: 2.0,
  dayCycle: Object.freeze({
    enabled: false,
    speed: 1,
    dayDurationMinutes: 5,
  }),
  /**
   * The night's own light: scene light = ambient + sun · I + color · intensity · f + lights, with
   * f = clamp((from − I) / (from − to)) for I the sun's intensity. It leaves Sun.intensity alone, so sun shadows and
   * point-light shadows keep reading the sun. intensity 0 = none.
   */
  night: Object.freeze({
    intensity: 0,
    color: 0x8aa0d8,
    from: 0.4,
    to: 0.1,
  }),
  /** Hour-to-color table for this scene, [{ hour, color }, …]; null = Sun.DEFAULT_COLORS. */
  colors: null,
});

/** DX-VOLUME: the layer Scene adds for the ShadowCasters' volumes (lighting.maxVolumes), and its place: over the decals, under castedShadows. */
export const VOLUME_LAYER = 'volumeShadows';
export const VOLUME_LAYER_Z = 1.5;

export const LIGHTING_DEFAULTS = Object.freeze({
  enabled: false,
  baseAmbient: 0.05,
  maxLights: 10,
  shadowsEnabled: false,
  /** The N lights nearest the view's centre that cast shadows, a tile each in the lamps' shadow map. Distinct from maxLights. */
  maxShadowCastingLights: 20,
  /** Each of those lights draws at most N in-range casters (compact order). */
  maxShadowsPerLight: 15,
  /** A caster keeps the N lights closest to it (0 = every light in range). */
  maxShadowsPerEntity: 0,
  maxShadowSprites: 1000,
  maxFlashes: 0,
  /**
   * DX-CASTER: the ShadowCasters that hold a volume at once (shadowCaster.setBox, addLevel, setHull). Above 0, and with a class
   * that lists ShadowCaster, the scene gets the volumeShadows layer and maxVolumes × maxVolumeVerts vertices of the mesh
   * arena on top of renderer.maxMeshVerts; 0 (the default) keeps neither, and a volume setter warns.
   */
  maxVolumes: 0,
  /**
   * Mesh arena vertices kept for each of lighting.maxVolumes: 16 holds a box with a cabin, or a hull of 16 points. It is a
   * share of one arena, so a volume may take more if others take less.
   */
  maxVolumeVerts: 16,
  resolution: 0.25,
  shadowResolution: 0.5,
  /** 1 = the shadow maps drawn every frame; N > 1 keeps them for N-1 frames. */
  shadowUpdateInterval: 1,
  /** With lighting.walls: the most vertices of a light's visibility polygon (what its sweep of the walls leaves). */
  maxPolygonVertices: 128,
  /**
   * E-191's keyed caster paths (the casters' rows by key, read from the sprites' statics). A frame whose casters ask for
   * their own way (setSprite({ frame }), a kind) takes the full rows by itself (N-188); false sends the full rows always,
   * a diagnostic to compare the two (the same picture, more work).
   */
  keyedCasters: true,
  /**
   * DX-SHADOW3D: a render with a footprint in its sheet's json (meta.footprints) casts its solid swept north to it at
   * each cell's own height, as the light bench's heightmap did (light under a table), instead of columns down to the
   * floor. A sheet without footprints keeps its columns.
   */
  footprintSolids: true,
  /**
   * DX-SHADOW3D (F7): a lamp's tile in the lamps' shadow map, texels a side (32 to 1024, every lamp's), or 'auto' (N-196,
   * E-551): each lamp's own by its reach and shadowResolution, at most 2 floor px a texel at resolution 1, from 64 to the side
   * the widest casting lamp would take (a power of two, to 1024), while the map stays within 4096 x 2048 texels. A tile spans
   * twice its lamp's reach.
   */
  lampShadowTile: 'auto',
  /**
   * E-508: a lamp that stays still (a street lamp) draws its volumes (VolumeShadowCaster) into its
   * tile once, into a cache, and copies them each frame, until it or a volume moves; a moving one (a car's headlights)
   * draws them every frame. The volumes' draw ran every vertex of every volume once a lamp each frame.
   */
  lampMapCache: true,
  /**
   * DX-PIXELSHADOW: pixel-art lighting. The light pass shades each world pixel whole, at its centre, and reads the sun's and
   * the lamps' maps with one tap, so light and shadows fall crisply on the art's pixel grid (as a pixel-art picture scaled
   * up with nearest is) instead of smoothly at the screen's. Best with lighting.resolution 1 and an atlas drawn 'nearest'.
   */
  pixelArt: false,
  /**
   * The taps of the sun's and the lamps' shadow maps a pixel of the light pass averages, 1 to 9 of the 3 x 3 texels around
   * its point: 1 the texel alone (a hard edge, on the texels' steps), 5 a cross (soft, the default), 9 all of them (the
   * softest). 2, 3, 6 and 7 soften an edge more along a row or a diagonal than across it (faceMap.js shadowTapsOf lays each
   * count out). Every tap is a texture read a map a pixel: on a GTX 1650, Predator's light pass (1080p, the light at half)
   * took 0.95, 1.03 and 1.10 ms in the afternoon with 1, 5 and 9. pixelArt takes 1. Read when the scene starts
   * (shadowSamplesOf).
   */
  shadowSamples: 5,
  /**
   * How much of a lamp's light its shadows take out, 0 to 1 (1, the default: all of it), as lighting.sun.shadowAlpha does
   * for the sun. Under 1 a crowd around a lamp lets some of its light through, as the shadows' layer's stamps did.
   */
  lampShadowAlpha: 1,
  /**
   * E-205, tiled light culling: the side, in px of the light pass's target, of the screen tiles whose lists of lights each
   * pixel loops over, 4 to 256 (lightCullingTileSizeOf). Not a resolution: every tile lists every light that reaches it, so
   * the picture is the same at any size; only the work moves. Smaller tiles follow the lights' reach closer (fewer lights a
   * pixel) but the CPU bins and uploads more of them each frame; bigger, the other way. Doubled while the tiles' texture
   * would pass 4096 rows. In Predator at night
   * (GTX 1650) 8, 16 and 32 px drew the light pass alike; 8 px bins 200 lamps in 0.034 ms against 0.023 and its texture is
   * 308 KB against 91. Read when the scene starts.
   */
  lightCullingTileSize: 16,
  /**
   * N-277: dither the light by half an 8-bit step (a noise of each pixel, of each art pixel with pixelArt), so a lamp's dim
   * falloff does not band into rings on a plain dark surface; no pixel moves more than one level. Off by default: it is a
   * few operations a light pixel, but on an Intel HD 620 it cost about 4 % of the drawn frames.
   */
  dither: false,
  /**
   * DX-LIGHTEDGES (lightEdges.js): the light, computed at a share of the canvas (resolution under 1), shown without crossing
   * the floor's edges where the entities write depth (pixel depth): a head in front of shaded floor keeps no rim of its own
   * light. false shows it stretched as a plain texture. OL-14: with lighting.walls and an oblique camera it is what turns
   * pixel depth on (a lit wall in front of its own shadow has that rim), so false leaves pixel depth off there too. N-299:
   * with walls where the entities write no depth (a flat view), they mark the canvas's stencil in a draw of their own
   * instead (no draw's order changes), and the edges read that.
   */
  lightEdges: true,
  /**
   * DX-SELFSHADOW: faces and sprites with height maps shade themselves and each other from the sun: steps towards it over
   * the face map's heights in the light pass (a crate's lid edge over its front, an arm over a body). WebGL for now.
   */
  selfShadow: false,
  /**
   * E-423: how the self-shadow walks towards a light over the heights, out to 28 floor px. 'steps' reads them at 6 fixed
   * steps of 4 px from 8 px on (an edge thinner than a step can fall between two, the first 8 px are not read); 'dda' reads
   * every cell the ray crosses, in order, its own skipped (Pixel Art Parallax's walk): a world px of the picture plane, or a
   * light texel where that is coarser (lighting.resolution under 1 at zoom 1), so its reads grow with the resolution
   * (about 9 at 0.25, 17 at 0.5, 34 at 1); two cells under the ray in a row shade, so a lone spike casts no freckle. It
   * costs those reads: gpuPassBench's self-shadow pass on a GTX 1650 (32 lamps) took 1.96 -> 5.71 ms at resolution 1 and
   * 0.64 -> 1.15 at 0.5 on WebGL (WebGPU 2.49 -> 6.57 and 0.76 -> 1.22), so 'steps' stays the default. Read when the scene
   * starts (selfShadowMarchOf).
   */
  selfShadowMarch: 'steps',
  /**
   * OL-6: the shading a sprite's own normals cause (its normal map's, or the ones its height map gives), for the sun and
   * for the lamps apart. A light's shading on a pixel is what the normal takes from it: 0 where the pixel gets what it
   * gets as drawn, 1 where it gets nothing. `subtract` comes off it first (what falls under 0 stays 0: a face shaded
   * less than that is lit as drawn), then `strength` multiplies what is left: 0 lights the sprite as it is drawn, 1
   * with nothing subtracted lights it by its normals. A strength over 1 (up to 100) darkens what is left faster, up to
   * the whole shading and never past it: a high subtract with a high strength shades few faces, and those fully
   * (0.5 subtracted and strength 6 leave the sun's shading untouched under 0.5 and whole at 0.6). The sun's shading runs from 0 to 1 - lighting.sun.skyLight (0.6
   * by default), a lamp's from 0 to 1. Faces (decorations with a normal) and sprites without maps do not read it. The
   * default (the owner's, 2026-11-18): under the sun, strength 1 with 0.5 subtracted, so only what turns well away from
   * the sun darkens, and by a tenth of the sun's light at most (a tree keeps its painted light, a roof's far slope
   * shows); under a lamp, the relief whole. normalShadingOf reads it.
   */
  normalShading: Object.freeze({
    sun: Object.freeze({ strength: 1, subtract: 0.5 }),
    lamps: Object.freeze({ strength: 1, subtract: 0 }),
  }),
  /**
   * OL-4: walls. true: an entity's `shadowCaster.setWall()` stops lamps and headlights at its Collider's outline, as tall
   * as the world: each light sweeps the walls in its reach (the spatial worker's neighbour lists, pre-render's visibility
   * sweep) and the light pass lights only what the light sees, the wall's own sprite included, whatever the camera. false
   * (the default): no sweep, and setWall warns.
   */
  walls: false,
  /**
   * OL-4: how a wall itself is lit where a lamp reaches its edge. 0 (the default): its own sprite, whole, as drawn (a wall
   * with no sprite of its own, a mesh or a tilemap, stays in its shadow). Above 0: the light enters every wall that many
   * px from the edge and fades out there, whatever is drawn in it (a rock lit along its rim), and no sprite is lit whole.
   */
  wallDepth: 0,
  /**
   * OL-4: the share of a lamp's light that still reaches the floor behind a wall, 0 to 1. 0.33 (the default, the look
   * the old pass had: a wall's shadow is a third as bright as the lamp's light beside it); 0 leaves a wall's shadow
   * with the scene's ambient and the other lights alone; 1 and walls stop nothing. A wall's `shadowCaster.opacity`
   * under 1 lets that much more of the rest through. lightBehindWallsOf reads it.
   */
  lightBehindWalls: 0.33,
  /**
   * OL-9: with lighting.walls, a lamp's walls kept from frame to frame. Pre-render gathers each lamp's walls every
   * frame; where the lamp, the walls in its reach and their opacity are what they were (a street lamp among houses),
   * it keeps the row the light pass reads and sweeps nothing. false sweeps every lamp every frame (to measure, or to
   * rule the cache out of a wrong shadow).
   */
  wallCache: true,
  /**
   * DX-GBUF: how the G-buffer passes draw. 'mrt' (default): the face map and the entity ids map in one pass with two
   * colour targets (WebGL2 drawBuffers, WebGPU two targets); 'pass': a pass each. Same picture; one pass costs about a
   * third less (E-377: 0.51 against 0.80 ms at the light's resolution 0.5, 1.65 against 2.46 at 1, GTX 1650, WebGL; the
   * same on WebGPU). Where the two-target render target cannot be made, the engine draws a pass each.
   */
  gbuffer: 'mrt',
  /**
   * DX-UNSHADED: spriteRenderer.unshaded works in this scene: the sprites carry their G-buffer words even without maps
   * or a shadow map (which turn them on by themselves, as an unshaded sheet does; faces do not). Off, a scene pays nothing.
   */
  unshaded: false,
  /**
   * 'sorted' (the default since 2026-11-23) — the halos (type 3 quads) join the entity list, each right after its entity's
   *   sprite (on its sort line), so it is drawn over its own entity and whatever stands in front covers it; unshaded
   *   (DX-GLOWRADIUS: the compact glow's frame carries DX-UNSHADED's mark), so the night does not darken a light's halo.
   *   That turns the G-buffer and the unshaded pass on: about 0.7 ms of GPU a frame against 'add' in Predator by night,
   *   with and without light3d, on a GTX 1650 (E-547's compact halos; R-1876).
   * 'add' — they go to the lightGlows ADD mesh: over everything, after the light (nothing in front covers them).
   * Any other value warns (Pixi's set-up) and draws as 'add'.
   */
  lightGlow: 'sorted',
  /**
   * E-404: the lightGlows layer's resolution against the canvas, in (0, 1]: with 'add', the glows are drawn into a target
   * this share of the canvas and added to the frame once, filtered up. A halo is pure fill (flashlightStressScene: 119
   * halos 4.8 ms of GPU a frame at 1920 x 1080, 0.007 ms under a 1 px scissor) and smooth enough that half the size does
   * not show. 1 draws them straight onto the frame. The lightGlows layer's resolution (Layer.get('lightGlows').resolution)
   * changes it at run time.
   */
  lightGlowResolution: 0.5,
  /** Additive radial quads for ParticleEmitter `lightRadius`. Off unless a scene opts in. */
  particleLights: Object.freeze({
    enabled: false,
    max: 256,
  }),
  sun: SUN_DEFAULTS,
});

/**
 * DX-GLOWRADIUS: whether a scene's halos are unshaded: a lit scene whose halos join the entities (lightGlow 'sorted'). The
 * atlas then marks the light gradient's frame unshaded (SpriteSheetRegistry.createBigAtlas's unshadedGlows).
 * @param {object|undefined} lighting config.lighting
 * @returns {boolean}
 */
export function unshadedGlowsOf(lighting) {
  return lighting?.enabled === true && (lighting.lightGlow ?? LIGHTING_DEFAULTS.lightGlow) === 'sorted';
}

/**
 * E-404: a scene's lightGlows resolution (lighting.lightGlowResolution), in [1/16, 1]; the default for a value that is not
 * a positive number.
 * @param {object|undefined} lighting config.lighting
 * @returns {number}
 */
export function lightGlowResolutionOf(lighting) {
  const v = Number(lighting?.lightGlowResolution);
  if (!(v > 0) || !Number.isFinite(v)) return LIGHTING_DEFAULTS.lightGlowResolution;
  return Math.min(1, Math.max(1 / 16, v));
}

/**
 * OL-4: a scene's lighting.lightBehindWalls in 0..1; the default's when it is missing or not a number.
 * @param {object|undefined} lighting config.lighting
 * @returns {number}
 */
export function lightBehindWallsOf(lighting) {
  const v = lighting?.lightBehindWalls;
  if (typeof v !== 'number' || !Number.isFinite(v)) return LIGHTING_DEFAULTS.lightBehindWalls;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** lighting.lampShadowAlpha within 0..1; anything that is not a number takes the default (1). */
export function lampShadowAlphaOf(lighting) {
  const v = lighting?.lampShadowAlpha;
  if (typeof v !== 'number' || !Number.isFinite(v)) return LIGHTING_DEFAULTS.lampShadowAlpha;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** lighting.shadowSamples' range: the 3 x 3 texels around a point. */
export const SHADOW_SAMPLES_MAX = 9;
/** lighting.lightCullingTileSize's range in px. */
export const LIGHT_CULLING_TILE_SIZE_MIN = 4;
export const LIGHT_CULLING_TILE_SIZE_MAX = 256;

/**
 * A scene's lighting.shadowSamples, an integer in 1..SHADOW_SAMPLES_MAX (a number outside clamped, a fraction rounded); the
 * default's when it is missing or not a number.
 * @param {object|undefined} lighting config.lighting
 * @returns {number}
 */
export function shadowSamplesOf(lighting) {
  const v = lighting?.shadowSamples;
  if (typeof v !== 'number' || !Number.isFinite(v)) return LIGHTING_DEFAULTS.shadowSamples;
  const n = Math.round(v);
  return n < 1 ? 1 : n > SHADOW_SAMPLES_MAX ? SHADOW_SAMPLES_MAX : n;
}

/** E-423: lighting.selfShadowMarch's walks. */
export const SELF_SHADOW_MARCHES = Object.freeze(['steps', 'dda']);

/**
 * A scene's lighting.selfShadowMarch: 'steps' or 'dda' (SELF_SHADOW_MARCHES); the default's for anything else.
 * @param {object|undefined} lighting config.lighting
 * @returns {'steps' | 'dda'}
 */
export function selfShadowMarchOf(lighting) {
  const v = lighting?.selfShadowMarch;
  return v === 'steps' || v === 'dda' ? v : LIGHTING_DEFAULTS.selfShadowMarch;
}

/**
 * A scene's lighting.lightCullingTileSize, an integer in LIGHT_CULLING_TILE_SIZE_MIN..LIGHT_CULLING_TILE_SIZE_MAX px (a
 * number outside clamped, a fraction rounded); the default's when it is missing or not a number.
 * @param {object|undefined} lighting config.lighting
 * @returns {number}
 */
export function lightCullingTileSizeOf(lighting) {
  const v = lighting?.lightCullingTileSize;
  if (typeof v !== 'number' || !Number.isFinite(v)) return LIGHTING_DEFAULTS.lightCullingTileSize;
  const n = Math.round(v);
  if (n < LIGHT_CULLING_TILE_SIZE_MIN) return LIGHT_CULLING_TILE_SIZE_MIN;
  return n > LIGHT_CULLING_TILE_SIZE_MAX ? LIGHT_CULLING_TILE_SIZE_MAX : n;
}

/** The most a normalShading strength is taken as (a slope: past it a threshold is a step already). */
export const NORMAL_SHADING_STRENGTH_MAX = 100;

/**
 * OL-6: a scene's lighting.normalShading: each subtract in 0..1, each strength in 0..NORMAL_SHADING_STRENGTH_MAX; the
 * default's for one that is missing or not a number (a scene may write any of them).
 * @param {object|undefined} lighting config.lighting
 * @returns {{ sun: { strength: number, subtract: number }, lamps: { strength: number, subtract: number } }}
 */
export function normalShadingOf(lighting) {
  const given = lighting?.normalShading;
  const one = (light, key) => {
    const of = given !== null && typeof given === 'object' ? given[light] : undefined;
    const v = of !== null && typeof of === 'object' ? of[key] : undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) return LIGHTING_DEFAULTS.normalShading[light][key];
    const top = key === 'strength' ? NORMAL_SHADING_STRENGTH_MAX : 1;
    return v < 0 ? 0 : v > top ? top : v;
  };
  return {
    sun: { strength: one('sun', 'strength'), subtract: one('sun', 'subtract') },
    lamps: { strength: one('lamps', 'strength'), subtract: one('lamps', 'subtract') },
  };
}

// ============================================================================
// CAMERA DEFAULTS (DX-CAMERA)
// ============================================================================

/**
 * What the scene's camera is (src/util/cameraView.js resolves it). Unset, the picture WeedJS always drew: a floor that is
 * not foreshortened and heights that rise as many px as they measure.
 * - pitch: degrees from the horizon, 90 straight down, 0 from the side. Gives floorScaleY = sin(pitch) and
 *   heightScaleY = cos(pitch) unless they are set.
 * - floorScaleY: how tall the floor is drawn against its width, in (0, 1]. Light pools are measured on the floor, so a
 *   light reaches R across and R * floorScaleY up and down: an ellipse. 1 = straight down (round pools), ~0.7 = a 3/4
 *   top-down view, 0.5 = 2:1 isometric. Point, particle and LiquidFun lights, cones, point-light shadows and
 *   the default floorScaleY of a ShadowCaster's volume read it.
 * - heightScaleY: screen px that a px of height rises (faces, height maps, volumes).
 * - yaw: degrees the view turns about the vertical (45 for an isometric diamond). Read by nothing yet.
 */
export const CAMERA_DEFAULTS = Object.freeze({
  pitch: null,
  yaw: 0,
  floorScaleY: null,
  heightScaleY: null,
});

// ============================================================================
// LAYER DEFAULTS
// ============================================================================

export const LAYER_DEFAULTS = Object.freeze({
  maxItemsPerLayer: 5000,
  resolution: 1.0,
  alpha: 1.0,             // mutable at runtime via layer.alpha = v (SAB + Atomics)
  blendMode: BLEND_MODES.NORMAL,
  /** Pixi scaleMode for custom shader RT upsample. */
  scaleMode: LAYER_SCALE_MODE.LINEAR,
  /**
   * Custom layers sort by foot Y only when they set ySorting: true.
   * Omitted means false. The entities layer is the exception: scene setup
   * copies renderer.ySort onto it.
   */
  ySorting: false,
});

// ============================================================================
// PRE-RENDER DEFAULTS
// ============================================================================

export const PRE_RENDER_DEFAULTS = Object.freeze({
  /**
   * E-198: when the physics pose of this vsync is not out yet as a frame starts, pre-render waits for it (up to the
   * frame less its own work and room for Pixi) instead of drawing the one physics published a vsync earlier: a frame
   * less from an input to the screen in a scene with bodies. A wait that times out turns the waits off for two seconds.
   */
  waitForPose: true,
  noLimitFPS: false,
  fixedFps: 0,
  /** When true, skip packing if >1 frame ahead of pixi (Atomics sync). */
  backpressure: true,
  /**
   * Skip entity viewport AABB and screenX/Y. Every active renderVisible
   * sprite (and adobe) is queued; CameraInOutListener / isOnScreen treat
   * them as on camera. Off-screen worlds grow RENDER_QUEUE_SIZE and pixi.
   * Particles, decorations, bullets, lights, and shadow gather still cull.
   * Default false — opt-in when the world is the viewport (bunny mark).
   */
  skipCull: false,
  /**
   * Blend the last two published physics poses while packing the render queue.
   * true lags display by up to one physics frame. Does not guess ahead
   * (no extrapolation).
   */
  interpolation: false,
  /**
   * Who writes GPU sprite instance rows (16-float AoS).
   * `preRender` = this worker packs. `pixi` = SoA only; pixi packs (keyed frames, E-177).
   */
  packGpuSprites: 'pixi',
  /**
   * Who runs the CPU painter (ySort / zIndex).
   * `none` = emit order. `preRender` = this worker paints. `pixi` = pixi paints the SoA.
   * Forced to `none` when renderer.ySort is off.
   */
  sortSprites: 'pixi',
  /** Viewport AABB margin as a fraction of canvas (pre-render + particle cull). */
  cullingRatio: 0.1,
  startFadingDecorationsAtZoom: 0.5,
  hideDecorationsAtZoom: 0.25,
  /**
   * Room in MB (whole, 0..1024) for the Adobe Animate assets' clip, frame and piece tables in the render-queue
   * memory, in a scene with Adobe characters. The memory is made before the assets
   * load, so it cannot be sized from them: a piece takes 46 bytes. An asset that does not fit is not drawn, and
   * pre-render logs one error naming it and this key.
   */
  adobeTablesMB: 4,
});

/** @param {boolean|null|undefined} value */
export function resolvePreRenderInterpolation(value) {
  if (value === true) return true;
  if (value && typeof value === 'object') return value.mode === 'interpolate';
  return false;
}

// ============================================================================
// NAVIGATION DEFAULTS
// ============================================================================

export const NAVIGATION_DEFAULTS = Object.freeze({
  enabled: false,
  cellSize: 32,
  maxFlowfields: 16,
  maxPaths: 64,
  maxPathLength: 128,
  maxProcessingMsPerFrame: 2,
  noLimitFPS: false,
  fixedFps: 0,
});

// ============================================================================
// DEBUG DEFAULTS
// ============================================================================

export const DEBUG_DEFAULTS = Object.freeze({
  maxDebugDrawEntries: 256,
  /**
   * Worker subtimers + SAB detail fields (Collect/Sort/Vis/Ray/Lights/…).
   * Independent of GameEngine({ debug }) — overlay ≠ profiler.
   * false (default) → only FPS + STEP_MS written; DebugUI shows Step / Load% / Fps.
   * Opt in per scene: debug: { collectDetailedStats: true }.
   */
  collectDetailedStats: false,
  /**
   * Ignored. A GPU clock (timestamp queries or onSubmittedWorkDone) wedges Chrome's
   * GPU process, and WebGL timer queries come back empty. The debug GPU row is counts only.
   */
  collectGpuStats: false,
  /**
   * For GPU profilers (WebGPU): the device also requests 'chromium-experimental-timestamp-query-inside-passes' when the
   * adapter has it (Chrome exposes it behind flags), so a timestamp can be written around each draw. The engine writes
   * none itself. Default off.
   */
  gpuTimestampsInsidePasses: false,
  /**
   * E-448's opaque pass (binary sprites' solid pixels first, nearest first, depth tested) wherever its gate says it
   * pays. 'auto' draws it on every GPU but Intel's integrated ones and tile-based ones, by the renderer's name (E-502:
   * the Intel HD 620 drew slower with it, an AMD APU faster; tile-based GPUs remove hidden surfaces themselves). true
   * draws it on every GPU, false on none: benches time a GPU with and without it.
   */
  opaquePass: 'auto',
  /**
   * Init / worker console.log spam (Scene bootstrap, pool init, atlas bake).
   * Independent of collectDetailedStats. Default off.
   */
  verboseWorkers: false,
  /** Warn when cmd-ring / Ray get non-unit (rotC,rotS) or dir. Off in prod. */
  assertRotCSUnit: false,
  /**
   * DX-GUARDS: the run-time checks (src/core/debug/devChecks.js) that name a game's mistakes while it runs. On from
   * source and in the debug bundle; the production bundle has none. false turns them off (the bench page does).
   */
  checks: true,
  /** DebugUI poll ms. GameEngine constructor override: debugUpdateInterval. */
  updateInterval: 100,
  /** DebugUI accordion section id, or null. Override: debugDefaultOpen. */
  defaultOpen: null,
});
