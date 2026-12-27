/**
 * TypeScript declarations for @weed.js/engine public API.
 * Source of truth for behavior: JavaScript sources under ../src/
 */

export {
  mixSeed,
  seededRandom,
  collisionPairKey,
  containerRadius,
  distanceSq2D,
  getDirectionFromAngle,
  getDirectionFromVector,
  getDirection8FromVector,
  mixTint,
  randomColor,
  rng,
  layerMask,
  normalizeAngle,
  dot2,
  randomUnitCS,
} from './utils';

// --- Config / enums (from ConfigDefaults.js) ---

export const ShapeType: Readonly<{
  Box: 0;
  Circle: 1;
  Polygon: 2;
  Chain: 3;
  BOX: 0;
  CIRCLE: 1;
  POLYGON: 2;
  CHAIN: 3;
}>;
export const MAX_POLYGON_VERTICES: 8;
export const Box2dBodyType: Readonly<Record<string, number>>;
export const STATE_CHANNELS: Readonly<Record<string, number>>;
export const COMPUTE_FLAG_STATIC: 2;
export const BLEND_MODES: Readonly<Record<string, number>>;

/** How a shader layer builds its density render target before the look fragment. */
export const LAYER_DENSITY_SOURCE: Readonly<{
  SPRITES: 0;
  LIQUID_FUN: 1;
}>;

/** What a compute layer packs into GPU storage. */
export const LAYER_COMPUTE_SOURCE: Readonly<{
  BOX2D_BODIES: 0;
  LIQUID_FUN: 1;
}>;

/** How a layer consumes subscriptions. Cached as Uint8 in the layer config SAB. */
export const LAYER_FEEDER_KIND: Readonly<{
  NONE: 0;
  BUILTIN: 1;
  SPRITES: 2;
  DENSITY: 3;
  COMPUTE: 4;
  MESH: 5;
}>;

/** Layer content / pipeline kind. Stored value is the string. */
export const LAYER_KIND: Readonly<{
  SPRITES: 'sprites';
  COVER: 'cover';
  STATIC: 'static';
  TILING: 'tiling';
  TILEMAP: 'tilemap';
  DENSITY: 'density';
  COMPUTE: 'compute';
  MESH: 'mesh';
  /** A layer of its own for particles ({@link ParticleEmitter.emit}'s `layer`): a ring of emits for each thread that emits, no render queue. */
  PARTICLES: 'particles';
  /**
   * A pass over the whole frame: its look's `uTexture` is everything drawn under it (and `uScene`, when the look names
   * it, the frame before the first pass). SCREEN layers chain in zIndex order and draw over every other layer.
   */
  SCREEN: 'screen';
  DECALS: 'decals';
  SHADOWS: 'shadows';
  LIGHTING: 'lighting';
}>;

/** {@link Layer.resolveSubscriptions} kind. */
export const LAYER_SUBSCRIBE_KIND: Readonly<{
  PARTICLE: 0;
  GAME_OBJECT: 1;
}>;

/** Soft-disk falloff for {@link LAYER_DENSITY_SOURCE}.LIQUID_FUN splat kernels. */
export const LAYER_SPLAT_FALLOFF: Readonly<{
  QUADRATIC: 0;
  SMOOTHSTEP: 1;
  GAUSSIAN: 2;
}>;

/** Pixi v8 TextureSource.scaleMode for low-res custom layer RT upsample. */
export const LAYER_SCALE_MODE: Readonly<{
  LINEAR: 0;
  NEAREST: 1;
}>;

/** Sprite atlas tiling. repeatX/Y is world-px period; 0 = stretch. */
export const SPRITE_TILE_MODE: Readonly<{
  STRETCH: 0;
  WORLD: 1;
  LOCAL: 2;
}>;

export type LayerDensitySource = typeof LAYER_DENSITY_SOURCE[keyof typeof LAYER_DENSITY_SOURCE];

export type LayerSplatFalloff = typeof LAYER_SPLAT_FALLOFF[keyof typeof LAYER_SPLAT_FALLOFF];

export type LayerScaleMode = typeof LAYER_SCALE_MODE[keyof typeof LAYER_SCALE_MODE];

export interface DefaultLayerEntry {
  zIndex: number;
  blendMode: number;
  ySort: boolean;
  /** A {@link LAYER_KIND}. */
  kind: string;
}

export const DEFAULT_LAYERS: Readonly<Record<string, DefaultLayerEntry>>;

/** What `Type.spawn(config)` passes to `onSpawned`: the game's own keys, whatever they are (always an object). */
export type SpawnConfig = Record<string, any> & {
  /**
   * Logic worker index that must run this entity’s logic. Omitted: the class's `static forceProcessOnLogicWorker`, if
   * any. -1: not pinned (each worker takes its share), even when the class pins.
   */
  forceProcessOnLogicWorker?: number;
  /**
   * The entity this one follows (an entity or its index), placed by `localX`, `localY` and
   * `localRotation` in the parent's frame (unlike `transform.parent = p` at run time, which keeps it where it is);
   * applied after the other keys and before onSpawned. A parent's onSpawned may spawn its children with `parent: this`,
   * and a parent spawned earlier in the same frame (from the page, a custom worker) may be named: the link waits for it.
   */
  parent?: GameObject | number | null;
  /** Its offset in the parent's frame, px (`transform.localX`). */
  localX?: number;
  /** `transform.localY`. */
  localY?: number;
  /** Its turn relative to the parent, radians (`transform.localRotation`). */
  localRotation?: number;
  /** Height above the floor, px, positive up (`entity.z`); a child's comes from its parent and `localZ`. */
  z?: number;
  /** A child's height over its parent, px (`transform.localZ`). */
  localZ?: number;
};

export interface GameEngineConfig {
  autoResize?: boolean;
  preventContextMenu?: boolean;
  preventDefaultKeys?: boolean;
  /** Full-window body styles (no margin, no scroll, black). Default true, false with a container. */
  injectStyles?: boolean;
  /**
   * The element the canvas fills, or a selector for it (one that matches nothing throws). With autoResize the canvas
   * follows the element's size. Default null: the canvas covers the window.
   */
  container?: HTMLElement | string | null;
  canvasWidth?: number;
  canvasHeight?: number;
  debug?: boolean;
  /**
   * Debug builds, pages served by npm run dev: a file change saves the running scene,
   * reloads the page and restores it. Off by default (other servers have no endpoint).
   */
  hotReload?: boolean;
  debugUpdateInterval?: number;
  debugDefaultOpen?: boolean | string | null;
  transitionCooldown?: number;
  /** Keep presenting to the canvas while the document is hidden. Default false. */
  presentWhenHidden?: boolean;
  /**
   * A scene change keeps the engine's spatial, logic, misc, pre-render and renderer workers (their code, compiled
   * modules and kernels; the renderer makes a new Pixi application on the next scene's canvas) and configures them for
   * the next scene, instead of starting new ones. Default true. The engine resets
   * its own state; module-level state of the game's own files stays, in the workers as on the page. false: every
   * scene starts new workers.
   */
  keepWorkers?: boolean;
  /**
   * URL of the service worker that makes the page cross-origin isolated (SharedArrayBuffer) on
   * hosts that cannot send COOP/COEP, resolved against the page. Default 'weed-sw.js', next to the
   * page, with a bundle; '/weed-sw.js', the site root, when the engine runs from source (its
   * workers load from /src/). The first visit reloads once. false never registers one.
   */
  isolationServiceWorker?: string | false;
  /** A game of several pages, through {@link Network}. */
  network?: GameNetworkConfig;
}

/** A room over WebRTC: one of its pages hosts and runs the game, the others draw it ({@link Network}). */
export interface GameNetworkConfig {
  /**
   * The scenes played over the network, classes or module URLs, the same list on every page: a client loads nothing
   * else, whatever the host says.
   */
  scenes: ReadonlyArray<typeof Scene | string>;
  /** The most who may play, the host among them (4; at most 64). */
  maxPlayers?: number;
  /**
   * Where the pages find each other: 'firebase' (the default with `firebase`), 'local' (tabs of one browser, to develop
   * and to test), or a store of one's own.
   */
  signaling?: 'firebase' | 'local' | object;
  /** The Firebase project's web config, with its databaseURL (Realtime Database). */
  firebase?: Record<string, unknown>;
  /** STUN and TURN servers. Google's STUN by default; two networks that block direct connections need a TURN server. */
  iceServers?: RTCIceServer[];
  /** 'relay': only through the TURN server, to see that it works; 'all' by default. */
  iceTransportPolicy?: 'all' | 'relay';
  /** How long a join waits for the host, ms (20000). */
  joinTimeoutMs?: number;
  /** Each step of the connection to the console. */
  log?: boolean;
}

/** What a player presses ({@link Network.getPlayerInput}). The same object for as long as the scene lasts, whoever sits there. */
export interface NetworkPlayerInput {
  /** 0, the host's. The lowest free one when it came, and its own until it leaves. -1: nobody's. */
  readonly playerId: number;
  /**
   * Its keyboard, used as {@link Keyboard}, on any thread: `keyboard.w`, `keyboard.isPressed('e')`. On the host, every
   * player's; on the rest, this page's own (another's has nothing pressed).
   */
  readonly keyboard: typeof Keyboard;
  /** Its mouse, used as {@link Mouse}: x and y in the world, wherever its own camera looks. */
  readonly mouse: typeof Mouse;
  /** Its gamepads, used as {@link Gamepad}. */
  readonly gamepad: typeof Gamepad;
}

/** How a component's field travels, in a class's `networkSync`: `{ Turret: { aim: { smooth: 'angle' } } }`. */
export interface NetworkFieldOptions {
  /** How far (in the field's own units) the others may have it from what it is before it is sent again. 0: any change. */
  tolerance?: number;
  /**
   * It goes to each new value over the time between sends, and not at once: true, or 'angle' for radians that go round. For
   * what changes all the time and is seen, as a turret's aim. Of a Float32Array or a Float64Array. A client whose camera does not
   * see the entity is told of it once it does (config.network.offScreenTolerance).
   */
  smooth?: boolean | 'angle';
}

/**
 * What {@link Network.connectionState} says. 'connected', a client's. 'waiting', a client's: nothing comes from its host for a moment, which paused the game, sleeps (a phone's hidden page) or is out
 * of reach; it goes on by itself when something does. 'disconnected': the host is gone.
 */
export type NetworkConnectionState = 'alone' | 'connecting' | 'hosting' | 'connected' | 'waiting' | 'disconnected';

/**
 * All a game says to the network, on any thread. The host's page runs the game; the entities of a class with
 * `static networkSync` are on the others by themselves, and what each player presses is on the host. On a page alone the same
 * calls are a game for one.
 */
export declare class Network {
  /** Make a room and host it; resolves with its code. From then on loadScene loads the scene on every page. The page's. */
  static createRoom(options?: { roomCode?: string }): Promise<string>;
  /** Join the room of a code (case, spaces and dashes do not matter). The host's scenes load by themselves. The page's. */
  static joinRoom(roomCode: string): Promise<void>;
  /** Leave the room. The scene stays as it is. The page's. */
  static leaveRoom(): Promise<void>;
  /** The room's code, as K7F2-Q9MX; '' outside one. */
  static readonly roomCode: string;
  /** How many are in the room, this page's player among them: some may have no scene yet, so they are not in playerIds. */
  static readonly playerCountInRoom: number;
  static readonly connectionState: NetworkConnectionState;
  /** What went and came since the scene started; null in a scene of one page. The page's. */
  static getStats(): Promise<{ channel: Record<string, any> | null; puppets: Record<string, number> | null } | null>;

  /** Whether this page runs the game: the room's host, or a page alone. */
  static readonly isHost: boolean;
  /**
   * On a client, from its scene's start until it has all that there was on the host when it came. What spawns and despawns
   * meanwhile did not happen now: `if (!Network.isCatchingUp)` before the noise and the smoke of an onSpawned or an onDespawned.
   */
  static readonly isCatchingUp: boolean;
  /** The id of this page's player: 0 on the host. */
  static readonly myPlayerId: number;
  /**
   * The ids of everyone who plays, this page's player's too, from the lowest. The same list every frame, until one comes or goes.
   * In a loop over many entities go through it by its places: a `for...of` makes an object each time it begins.
   */
  static readonly playerIds: readonly number[];
  /**
   * What a player presses. On the host, any player's; on the others this page's own, and nothing pressed of the rest. For one who
   * is not there (it left; -1, nobody), one with nothing pressed.
   */
  static getPlayerInput(playerId: number): NetworkPlayerInput;
  /** The round trip between a player's page and the host's, ms: 0 for the host, NaN when it is not known. */
  static getPlayerPing(playerId: number): number;
  /** Whether a player plays now. */
  static isPlayerConnected(playerId: number): boolean;
  /**
   * Whether a player's page is hidden (another tab, a phone's other app) or, on the host, out of reach for the moment: it is in
   * the game still, with nothing pressed until it is back.
   */
  static isPlayerAway(playerId: number): boolean;

  /**
   * From this page's player to the host, whose Network.onMessage(name) runs once, on its next frame. On the host, and on a page
   * alone, it is to itself. From any thread.
   * @param data numbers, strings, booleans, lists, typed arrays, entities, and plain objects of them
   */
  static sendToHost(name: string, data?: unknown): void;
  /** From the host to every page, its own too. From any thread. */
  static sendToAllPlayers(name: string, data?: unknown): void;
  /** From the host to one player's page. From any thread. */
  static sendToPlayer(playerId: number, name: string, data?: unknown): void;
  /**
   * What to do when a message of that name comes, `playerId` the one who sent it. In the scene, not in a worker. Returns what
   * stops hearing it; asked for while there is a scene, it goes with the scene. So do the four below.
   */
  static onMessage(name: string, listener: (data: any, playerId: number) => void): () => void;
  /**
   * Somebody comes to play: on the host's page, and on a page alone. It is told of those already there too, its own player among
   * them, so what each one needs is made here: `Sheep.spawn({ playerId, x, y })`.
   */
  static onPlayerJoined(listener: (playerId: number) => void): () => void;
  /** A player left: on the host's page. */
  static onPlayerLeft(listener: (playerId: number) => void): () => void;
  /** Another connectionState, or somebody came into the room or left it: for the page's menu. */
  static onConnectionStateChanged(listener: (connectionState: NetworkConnectionState, playerCountInRoom: number) => void): () => void;
  /** The pages found something in each other, as another version of the scene. */
  static onError(listener: (error: Error) => void): () => void;
}

/** Main-thread camera snapshot synced from {@link Camera} static state. */
export interface SceneCameraView {
  zoom: number;
  x: number;
  y: number;
}

export interface SceneBuiltinState {
  pause: boolean;
}

export interface MemoryUsageCategorySummary {
  totalBytes: number;
  totalFormatted: string;
  bufferCount: number;
  children: Record<string, MemoryUsageCategorySummary> | null;
}

export interface MemoryUsageSummary {
  totalBytes: number;
  totalFormatted: string;
  bufferCount: number;
  categories: Record<string, MemoryUsageCategorySummary>;
  flatBreakdown: Record<string, number>;
}

export interface SceneMemoryComponentAllocation {
  bytes: number;
  formatted: string;
  capacity: number;
  entityTypeCount: number;
  entityPoolSlots: number;
  bytesPerSlot: number;
  estimatedUsedSlots: number;
  estimatedUnusedSlots: number;
  estimatedUnusedBytes: number;
  estimatedUnusedFormatted: string;
  dedicatedPool: boolean;
}

export interface SceneMemoryUsageReport extends MemoryUsageSummary {
  componentAllocations: Record<string, SceneMemoryComponentAllocation>;
}

export interface SharedBufferSizeBreakdown {
  total: number;
  totalFormatted: string;
  breakdown: Record<string, number>;
  categories: Record<string, MemoryUsageCategorySummary>;
  bufferCount: number;
}

export interface SceneWorkers {
  spatialWorkers: Worker[];
  logicWorkers: Worker[];
  physics: Worker | null;
  renderer: Worker | null;
  misc: Worker | null;
  preRender: Worker | null;
  /**
   * The lighting worker, present when the resolved config has `lighting.shadows` or `lighting.walls`
   * (read once at load); null otherwise.
   */
  lighting: Worker | null;
  /** A worker per copy of each `static customWorkers` class, in declaration order. */
  customWorkers: Worker[];
}

export interface SceneComponentDataBuffers {
  Transform: SharedArrayBuffer | null;
  RigidBody: SharedArrayBuffer | null;
  Collider: SharedArrayBuffer | null;
  SpriteRenderer: SharedArrayBuffer | null;
  [componentName: string]: SharedArrayBuffer | null | undefined;
}

export interface SceneBuffers {
  neighborData: SharedArrayBuffer | null;
  activeEntitiesData: SharedArrayBuffer | null;
  inputData: SharedArrayBuffer | null;
  cameraData: SharedArrayBuffer | null;
  debugData: SharedArrayBuffer | null;
  debugDrawData: SharedArrayBuffer | null;
  frameRateData: SharedArrayBuffer | null;
  componentData: SceneComponentDataBuffers;
  gridEntities: SharedArrayBuffer | null;
  gridCounts: SharedArrayBuffer | null;
  rendererStats: SharedArrayBuffer | null;
  miscStats: SharedArrayBuffer | null;
  physicsStats: SharedArrayBuffer | null;
  spatialStats: SharedArrayBuffer | null;
  logicStats: SharedArrayBuffer | null;
  /** The lighting worker's stats block; null in a scene without the lighting worker. */
  lightingStats: SharedArrayBuffer | null;
  queryResults: SharedArrayBuffer | null;
  queryVersion: SharedArrayBuffer | null;
  bodyDirtyFlags: SharedArrayBuffer | null;
  bodyDirtyWords: SharedArrayBuffer | null;
  bodyGeneration: SharedArrayBuffer | null;
}

export interface SceneRegisteredClassEntry {
  class: typeof GameObject;
  count: number;
  startIndex?: number;
  entityType?: number;
  scriptPath?: string | null;
  components?: (typeof Component)[];
}

export type SceneEntityDefinitionTuple = [typeof GameObject, number];

export type SceneQueryTuple = readonly (typeof Component)[];

/**
 * `config.lighting`. The keys of the 3D light mode and the common ones are typed; the others are in the guide's
 * "Lights and shadows".
 */
export interface SceneLightingConfig extends Record<string, unknown> {
  /** Default false: no light pass at all. */
  enabled?: boolean;
  /** The light at night, with the sun down (default 0.05). */
  baseAmbient?: number;
  /**
   * The lights one frame draws. null (the default): every light the scene holds (its LightEmitter classes' pools, the Flash
   * pool among them), up to the GPU's largest texture side. A number caps it to save memory (the light-data texture's width
   * and the walls' rows grow with it); past it, a frame keeps the lights nearest the view's centre. A number wider than the
   * GPU's texture is a load error.
   */
  maxLights?: number | null;
  /**
   * ShadowCasters cast shadows (default false), from shadow maps in the floor's terms: the sun's takes out the sun's light
   * alone (Sun.shadowAlpha of it) and falls on what has height (faces, sprites with maps) where it is, leaving the lamps
   * lit; a lamp that casts gets a map of its own (a tile in an atlas) that takes out its light alone, the caster's height
   * and the lamp's LightEmitter.elevation making the shadow's length (a lamp at elevation 0 casts none). A ShadowCaster's
   * volume (setBox, setHull) casts into both. A picture of one view casts its card, a render with a height map its solid
   * (the sheet and the entity can say otherwise: ShadowCaster). WebGL and WebGPU.
   */
  shadows?: boolean;
  /** The lights with castShadows nearest the camera that cast shadows, one tile each in the lamps' map (default 20). */
  maxShadowCastingLights?: number;
  /** At most this many casters in range for each of those lights (default 15). */
  maxShadowsPerLight?: number;
  /** The light pass's size against the canvas (default 0.25); 1 for sharp shadow edges on pixel art. */
  resolution?: number;
  /** The size of the sun's shadow map against the canvas, and how sharp the lamps' tiles are (default 0.5). */
  shadowResolution?: number;
  /**
   * The frames between two computations of the light, 1 to 60 (default 1: every frame). 2 computes it at 30 frames a
   * second while everything else draws at 60: the shadow maps on one frame, the light pass on the next, so each frame
   * carries about half of it; the frames between show the last light, moved with the camera. Lights, shadows and the
   * shading of moving sprites follow at that rate (a car's headlights trail it by up to N - 1 frames); a zoom, a turn of
   * the camera, a jump of it or a resize computes it at once. Live: `Scene.config.lighting.updateInterval = 2` while the
   * scene runs, from any thread (a quality menu), reaches every worker from its next frame; an integer from 1 to 60, a
   * RangeError otherwise. The debug UI's Light tab writes it the same way.
   */
  updateInterval?: number;
  /**
   * The ShadowCasters that hold a volume at once (shadowCaster.setBox, addLevel, setHull). Default 0: no volumes,
   * and the scene pays nothing for them (a volume setter warns). Above 0 the scene gets the volumeShadows layer and
   * maxVolumes × maxVolumeVerts vertices of the mesh arena; when that is full, a volume warns.
   */
  maxVolumes?: number;
  /** The mesh arena's vertices kept for each of maxVolumes (default 16: a box with a cabin, or a hull of 16 points). */
  maxVolumeVerts?: number;
  /**
   * Particles with a `lightRadius` light the floor around them, in their own tint and alpha. Default false: `lightRadius`
   * does nothing, and a dev check warns once. There is no cap: every particle of an emit that has a radius lights.
   */
  particleLights?: boolean;
  /**
   * With `walls`: the most vertices of a light's visibility polygon, what is left of its circle once the walls cut it
   * (default 128). Above 512 the light pass keeps one vertex in every few.
   */
  maxPolygonVertices?: number;
  /**
   * Texels a side of a lamp's tile in the lamps' map, 32 to 1024, the same for every lamp (less, with a warning, when
   * `maxShadowCastingLights` tiles of it do not fit a 4096 x 4096 map); 'auto' (the default): each lamp's own, by how far
   * its shadows reach and `shadowResolution`. A tile spans twice that reach.
   */
  lampShadowTile?: number | 'auto';
  /**
   * Pixel-art lighting: each world pixel is lit whole, at its centre, and the sun's and the lamps' maps are read with one
   * tap, so light and shadows fall crisply on the art's pixel grid. Best with lighting.resolution 1 and
   * renderer.atlasScaleMode 'nearest'. Default false.
   */
  pixelArt?: boolean;
  /**
   * How many texels of the sun's and the lamps' shadow maps a pixel of the light averages, 1 to 9 of the 3 x 3 around its
   * point (default 5, a cross): 1 a hard edge on the texels' steps, 9 the softest. 2, 3, 6 and 7 soften an edge more along a
   * row or a diagonal than across it. Each one is a texture read a map a pixel. pixelArt takes 1. Read when the scene starts.
   */
  shadowSamples?: number;
  /** How much of a lamp's light its shadows take out, 0 to 1 (default 1), as sun.shadowAlpha does for the sun. */
  lampShadowAlpha?: number;
  /**
   * Dither the light by half an 8-bit step, so a lamp's dim falloff does not band into rings on a plain dark surface (no pixel
   * moves more than one level). Default false: on an Intel HD 620 it cost about 4 % of the drawn frames.
   */
  dither?: boolean;
  /** The light at a share of the canvas shown without crossing the floor's edges, so a sprite over its own shadow has no lit rim on the floor round it (default true). */
  lightEdges?: boolean;
  /**
   * Faces and sprites with height maps shade themselves and each other from the sun (steps towards it over
   * the heights in the light pass), and from each lamp with a tile when shadows are on. Default false.
   */
  selfShadow?: boolean;
  /**
   * How the self-shadow walks towards a light over the heights, out to 28 floor px. 'steps' (the default) reads them at 6
   * fixed steps of 4 px from 8 px on; 'everyCell' reads every cell the ray crosses, in order (a world px, or a light texel where
   * that is coarser), and two cells in a row above the ray shade: the first 8 px are read, a thin edge is not stepped over
   * and a lone spike leaves no freckle. Its reads grow with `resolution` (about 9 at 0.25, 17 at 0.5, 34 at 1): on a
   * GTX 1650 the self-shadow pass took about 2.9 times the steps' time at resolution 1 and 1.8 times at 0.5. Read when the
   * scene starts.
   */
  selfShadowMarch?: 'steps' | 'everyCell';
  /**
   * The shading a sprite's own normals cause (its normal map's, or the ones its height map gives), for the sun and for
   * the lamps apart. A light's shading on a pixel is what the normal takes from it (0: lit as drawn; 1: no light).
   * `subtract` comes off it first (what falls under 0 stays 0, so a face shaded less than that is lit as drawn), then
   * `strength` multiplies the rest: 0 lights the sprite as it is drawn, 1 with nothing subtracted by its normals. Each
   * `subtract` from 0 to 1, each `strength` from 0 to 100: over 1 it darkens what is left faster, up to the whole
   * shading and never past it (a high subtract with a high strength shades few faces, and those fully). The sun's
   * shading runs up to `1 - sun.skyLight` (0.6 by default), a lamp's up to 1. Default
   * `{ sun: { strength: 1, subtract: 0.5 }, lamps: { strength: 1, subtract: 0 } }`: by day only what turns well away
   * from the sun darkens, and by a tenth of the sun's light at most; under a lamp, the relief whole. Faces and sprites
   * without maps do not read it.
   */
  normalShading?: {
    sun?: { strength?: number; subtract?: number };
    lamps?: { strength?: number; subtract?: number };
  };
  /**
   * Walls (default false). true: an entity's `shadowCaster.setWall()` stops lamps and headlights (point and cone lights)
   * at its Collider's outline, as tall as the world, with any camera; each light that casts shadows sweeps the walls in
   * its `shadowRange`, and the light pass lights only what it sees. Behind a wall a light keeps a third of its strength,
   * and `shadowCaster.opacity` under 1 lets `1 - opacity` of the rest through. It turns the G-buffer pass on: the light
   * pass tells a wall's own pixels by their entity. false: setWall warns once and changes nothing.
   */
  walls?: boolean;
  /**
   * With `walls`: how a wall itself is lit where a light reaches its edge. 0 (the default): its own sprite, whole, as
   * drawn; a wall with no sprite of its own (a MeshRenderer, a tilemap) stays in its own shadow. Above 0: the light
   * enters every wall that many px from the edge it reaches and fades out there, whatever is drawn in it (a rock lit
   * along its rim), and no sprite is lit whole.
   */
  wallDepth?: number;
  /**
   * With `walls`, the share of a lamp's light that still reaches the floor behind a wall, 0 to 1 (default 0.33: a
   * wall's shadow a third as bright as the light beside it). 0: a wall's shadow keeps nothing of that lamp.
   */
  lightBehindWalls?: number;
  /**
   * spriteRenderer.unshaded works in this scene even without a sheet with maps, an unshaded sheet,
   * `lightGlow: 'sorted'`, a shadow map or `walls` (which give the sprites their G-buffer words by themselves; faces do not).
   * Default false: a scene without them pays nothing.
   */
  unshaded?: boolean;
  /**
   * How the lights' halos (LightEmitter.glow) are drawn. 'sorted' (default): each right after its entity's sprite, on its
   * sort line, so what stands in front covers it, and unshaded (the night does not darken it); it turns the G-buffer and
   * the unshaded pass on. 'add': on the lightGlows layer, added over the lighting and over everything (nothing in front
   * covers them).
   */
  lightGlow?: 'add' | 'sorted';
  /**
   * The lightGlows layer's size against the canvas, 1/16 to 1 (default 0.5): the glows are drawn into a target that size
   * and added to the frame once, filtered up; a halo is smooth, and its fill costs a quarter at 0.5. 1 draws them onto the
   * frame. `Layer.get('lightGlows').resolution` changes it at run time.
   */
  lightGlowResolution?: number;
  /**
   * The sun and the day (src/util/configDefaults.js SUN_DEFAULTS). Live while the scene runs, from any thread
   * (`Scene.config.lighting.sun.skyLight = 0.5`): every key but `startHour` and `colors`, each the word Sun's accessor of
   * the same name writes (night's keys: Sun.nightIntensity, nightColor, nightFrom, nightTo), so `Sun.skyLight = 0.3` and
   * the config read the same value; and the day cycle's two keys (minutes above 0, a RangeError otherwise). Sun is also
   * where the sun's computed state is read (Sun.hour, Sun.nightFactor, the shadows' direction).
   */
  sun?: SunInitConfig & { dayCycle?: { enabled?: boolean; dayDurationMinutes?: number } };
}

/** `config.renderer`: the keys this file types (the rest are in RENDERER_DEFAULTS, src/util/configDefaults.js). */
export interface SceneRendererConfig extends Record<string, unknown> {
  /**
   * 'webgl' or 'webgpu'. Unset (the default): WebGL, or WebGPU when the scene needs it (a
   * layer with a compute shader, or a look shader with only a WGSL version), said in one console line.
   * scene.gpu.backend says which. Compute layers need WebGPU: 'webgl' with one throws.
   */
  backend?: 'webgl' | 'webgpu';
  /** The entities layer drawn in the painter's order, by their feet (default false). */
  ySort?: boolean;
  /**
   * The atlas's and textures' mip chain. null (default): on with a linear atlas (a sprite zoomed out reads a small level), off
   * with a nearest one (pixel art stays crisp). true or false forces it. The atlas takes a third more memory.
   */
  mipmaps?: boolean | null;
  /**
   * With mip levels, how a sprite drawn smaller than its picture reads them. 'linear': the two levels nearest its
   * size on the screen, blended (trilinear), smooth while the camera zooms. 'nearest': the one level nearest its size:
   * fewer texels a pixel, and a step in sharpness where a sprite's size crosses from one level to the next. Unset or null
   * (the default): as atlasScaleMode, trilinear on the default linear atlas; the running config holds the value it
   * resolved to. The whole atlas (every sprite, particle and fill reads it) and the scenery's copies of its frames;
   * without mip levels it changes nothing. Anything else throws when the scene loads. Live:
   * `Scene.config.renderer.atlasMipmapFilter = 'nearest'` (or 'linear') while the scene runs restyles the atlas from the
   * renderer's next frame.
   */
  atlasMipmapFilter?: 'linear' | 'nearest' | null;
  /**
   * The share of the canvas's width and height the frame draws, 0.25 to 1 (default 1); the browser
   * stretches the picture to the canvas. 0.5 draws a quarter of the pixels, for a weak GPU. The game's coordinates, the
   * camera and the mouse stay the canvas's; the light's and the look layers' targets keep their own shares. Anything else
   * throws. Live: `Scene.config.renderer.renderScale = 0.75` draws the next frame at it.
   */
  renderScale?: number;
  /**
   * While the frames are drawn slower than autoQualityMinFps, lower the quality a step at a time: the
   * light at half its resolution, the light and shadows every other frame, then the frame at 3/4 and 1/2 of
   * renderScale; with the frame rate back for a while, raise it a step (a step that failed waits longer before the next
   * try). {@link AutoQuality.level} reads where it is. false (default): the scene draws as configured. Live.
   */
  autoQuality?: boolean;
  /** The frames a second under which autoQuality lowers the quality, 10 to 240 (default 55). Live. */
  autoQualityMinFps?: number;
  /**
   * Each entity pixel's place on the floor corrects the painter: a pixel with a height map at its own height,
   * a face (a decoration with a normal) at its plane's depth, every other pixel at its sprite's foot, the painter breaking
   * ties. Unset (the default), on with an oblique camera (floorScaleY under 1) when a sheet has maps (heightMap, normalMap
   * or reliefMap), a decoration carries a face's normal, or the scene has walls (lighting.walls) and its light is drawn
   * under the canvas's size (lighting.resolution under 1, lighting.lightEdges not false: the light's edges need the
   * entities' depth); true or false forces it (true still needs maps, faces or such walls).
   * WebGL and WebGPU.
   */
  pixelDepth?: boolean;
  /**
   * With atlasScaleMode 'nearest', where the pixel snap puts an axis-aligned sprite on the screen's pixel grid.
   * true (default): its corners, so sprites laid edge to edge (a floor of tiles) share their edges' pixels; at a
   * fractional zoom a sprite is then a pixel wider or narrower from place to place, and one that moves can change by a
   * pixel as it goes. false: its origin only, its size on screen kept, which at some fractional zooms (16 px pieces at
   * 1.2 or 1.45) leaves a column of background between neighbours every few sprites. A turned or sheared sprite snaps
   * its origin either way.
   */
  pixelSnapCorners?: boolean;
}

/** When a spatial worker's frame starts (`config.spatial.startOn`). */
export type SpatialStartOn = 'vsync' | 'logicDone';

/** Merged runtime scene config (static defaults + `Scene.config` + nested worker blocks). */
export type SceneConfig = Record<string, unknown> & {
  /**
   * Entity id width. 'auto' (default): 16-bit ids while the scene's pools hold at most 65535 entities, 32-bit
   * past that, decided when the scene is built. 16 or 32 forces one (32: up to 1048575 entities).
   */
  entityIdWidth?: 'auto' | 16 | 32;
  /**
   * What the camera is, once for the scene. `pitch` is radians from the horizon (`Math.PI / 2` straight down, 0
   * from the side); `floorScaleY` (default sin(pitch), or 1 without a pitch) is how tall the floor is drawn against its
   * width, which makes light pools and cones ellipses; `heightScaleY` (default cos(pitch), or 1) is the screen px a px of
   * height rises (faces, height maps, both shadow maps, pixel depth). Give the scales when the pictures do not follow the
   * trigonometry. An oblique camera (floorScaleY under 1) is what turns renderer.pixelDepth on by itself. Pitch π/2 and
   * pitch 0 are the two flat views: the plane that faces the camera (the ground from above, the backdrop the lights pool
   * on from the side) is the floor, drawn as it is (floorScaleY 1), and height points at the camera (heightScaleY 0), so
   * a sprite without a height map lies in that plane. The pitch picks nothing else about the light: walls are
   * lighting.walls, with any camera. A sheet whose pictures and maps
   * were drawn for another camera says so ({@link SceneSpritesheetAsset.artCamera}): its heights are scaled to this one
   * at load.
   */
  camera?: { pitch?: number; floorScaleY?: number; heightScaleY?: number };
  /**
   * How the scene's atlas is packed (the rest of the keys are in ASSETS_DEFAULTS, src/util/configDefaults.js). Not the
   * scene's `static assets`, which lists the files.
   */
  assets?: Record<string, unknown> & {
    /** The atlas's largest width in px (default 4096). */
    maxAtlasWidth?: number;
    /** The atlas's largest height in px (default 4096). */
    maxAtlasHeight?: number;
    /**
     * Normal maps that are alike, kept once (default `Math.PI / 12`, 15°). Frames that draw the same part of their
     * characters (the pieces of two `.lpc` characters: "walk up 3, torso") share one when the mean angle between their
     * normals is at most this many radians; what the shared map lacks under a frame is filled with the frame's own normals.
     * A higher angle takes less video memory and lights each character a little more by another's shape; 0 shares identical
     * maps only. 0 to π: any other value fails the load.
     */
    shareNormalsWithinAngle?: number;
    /**
     * A packed atlas is kept in Cache Storage, keyed by a hash of its inputs (every source file's bytes, the options,
     * the engine), and loaded from it the next time the scene loads (default true). false packs it every load.
     */
    atlasCache?: boolean;
  };
  /** The particles among the entities, the zenithal curve and the floor's decals (the rest of the keys are in PARTICLE_DEFAULTS, src/util/configDefaults.js). */
  particle?: Record<string, unknown> & {
    /**
     * How many particles the entities' layer holds for each thread that emits (the page and each logic worker): what an
     * emit with no `layer` draws among the sprites. Each such thread has a ring of the next power of two of it (at least
     * 64). 0, the default: none, and an emit with no `layer` warns once and emits nothing. Up to 1 048 575.
     */
    maxParticlesPerThread?: number;
    /** Where the camera looks straight down (`camera.pitch` π/2, or `heightScaleY` 0): the height in px that `zenithalScaleFactor` and `zenithalAlphaFade` are measured against (default 50). */
    zenithalMaxHeight?: number;
    /** There, a particle at `z` is drawn with its scale times 1 + z / `zenithalMaxHeight` × this (default 0.5). */
    zenithalScaleFactor?: number;
    /** There, a particle at `z` is drawn with its alpha times 1 − min(z / `zenithalMaxHeight` × this, 1) (default 0: no fade). */
    zenithalAlphaFade?: number;
    /** The floor keeps stamps: what a particle with `stayOnTheFloor` leaves where it lands, and {@link Decal.stamp}'s. Default false. */
    decals?: boolean;
    /** World px of one tile of the decals (default 256). */
    decalsTileSize?: number;
    /** Decal pixels for each world px (default 0.5). */
    decalsResolution?: number;
    /**
     * GPU memory the floor's decal tiles may take, MB (default 128; 0: no cap). Past it a new tile takes the slot of the
     * farthest tile out of view; with none, the stamp is dropped (warned once).
     */
    decalsMaxMegabytes?: number;
  };
  /** Scene lighting; the 3D light mode's keys are typed in {@link SceneLightingConfig}. */
  lighting?: SceneLightingConfig;
  /** The renderer: the backend, the painter and pixel depth ({@link SceneRendererConfig}). */
  renderer?: SceneRendererConfig;
  /** A scene played over the network (GameEngineConfig.network): the same on every page. */
  network?: {
    /** Sends a second (10). The client fills the frames between them. */
    sendsPerSecond?: number;
    /** The most times a second a client says what its player pressed and where its mouse is (60); nothing changed, none. */
    inputsPerSecond?: number;
    /**
     * How far the client may have a unit from where the host has it before it is sent again (1): px of its screen, and of the
     * world when it looks from nearer than zoom 1.
     */
    tolerance?: number;
    /**
     * The same, px of the world, for a unit that the client's camera does not see, and the most for one that it sees from afar
     * (8). As `tolerance` to have every unit as finely as those on the screen.
     */
    offScreenTolerance?: number;
    /** The most a send may take, as kbit/s (3000); a link that bears less gets less. */
    maxKbps?: number;
    /** How far behind the host the client draws, ms (100). */
    delayMs?: number;
    /** The fastest a synced unit goes, px a second (1000). */
    maxSpeed?: number;
    /** A correction past this (px) is a jump: the unit does not walk there (200). */
    snapDistance?: number;
    /**
     * An entity with a {@link PlayerInput} answers its own player at once: on that player's page its tick() runs too, with that
     * page's controls, and what the host says of it later puts it right (true). False: it is drawn where the host has it, as all the
     * rest: a round trip and `delayMs` late.
     */
    predictOnClient?: boolean;
  };
  /** The spatial grid and its neighbour lists (the rest of the keys are in SPATIAL_DEFAULTS, src/util/configDefaults.js). */
  spatial?: Record<string, unknown> & {
    /**
     * When a spatial worker's frame starts. 'vsync' (default): on the vsync, with every other worker. 'logicDone':
     * once the logic workers' frame of this vsync has ended, so the neighbour search runs while logic leaves the cores
     * free; on the vsync when its own step would not fit in the frame after logic's. An array gives one per spatial
     * worker (`['vsync', 'logicDone']`: the second waits); a worker past its end starts on the vsync. With several
     * spatial workers a worker reads the other's cells as that one last wrote them, up to a frame old.
     */
    startOn?: SpatialStartOn | SpatialStartOn[];
    /**
     * Which of its ticks a class's list comes before, with neighborTickInterval > 1 and logic.staggeredUpdates
     * (every P frames, P the smallest multiple of the class's tickInterval T not under neighborTickInterval). 'idBlocks'
     * (default): spread over the period by contiguous blocks of the class's slots, and a list kept past
     * neighborReuseMaxFrames rebuilt on its own refresh frame (up to a period past the cap), not on the frame it reaches
     * the cap. 'none': the first of the period, so the class's refresh lands on T frames of every P.
     */
    neighborRefreshSpread?: 'none' | 'idBlocks';
  };
  physics?: Record<string, unknown> & {
    /**
     * Default true. false = do not create the Box2D WASM worker;
     * Transform pose binds to a Weed SAB. RigidBody vel / Collider / LiquidFun / Box2d queries need true.
     */
    enabled?: boolean;
    /** Global ColliderFixture slot count for the scene (not per body). */
    maxFixturePoolSize?: number;
    /**
     * Box2D's memory in MB, whole, 16..2048 (default 128). Read once, when the physics worker
     * starts; committed up front and never grown. Size it from the memory panel's Box2D peak;
     * running out stops physics with an error that names this key.
     */
    wasmMemoryMB?: number;
    /**
     * Every this many physics steps (30 by default; 0 = never), at the start of the step, Box2D puts its awake bodies
     * back in body id order, and in the next few steps its contacts in body order, which sleeping and waking scramble.
     * Results are the same bit for bit; the step reads memory in order. The reorder runs on the physics workers: at
     * 38 000 awake bodies about 1.3 ms in its first step and 0.5 ms in each of the next four. A whole number;
     * anything below 1 is 0.
     */
    awakeReorderInterval?: number;
    /**
     * Capacity of the contact, sensor and hit event rings. `'auto'` (default) derives it from the
     * scene's body pools (`4×` bodies, rounded up, floor `8192`) when any entity has
     * `CollisionListener`, or `256` without one. An explicit number is clamped to at least `256`. The rings are made
     * with the next power of two at or above it.
     */
    contactRingCapacity?: number | 'auto';
    /**
     * The physics queries each logic worker may ask a frame with the `...NextFrame` calls
     * ({@link Box2d.queryAABBNextFrame} and the rest), answered through `onPhysicsQuery`. `'auto'` (default): `1024`
     * when any entity type defines `onPhysicsQuery`, else `0` (no rings). A frame's requests share 8 hits a request:
     * each keeps at most an even share of what the ones before it left. A call past the frame's capacity returns false.
     */
    queryRingCapacity?: number | 'auto';
    /** Capacity of the ring the threads send pose and velocity writes to physics through (read at load; default `4096`; rounded up to a power of two). */
    commandRingCapacity?: number;
    /**
     * Whether Box2D's pool threads spin through a step instead of sleeping between its phases: false
     * (the default) sleeps; 'auto' spins where every engine thread has a logical CPU of its own; true forces it. A
     * spinner saves the ~1.5 ms a wake takes on Windows and holds its CPU meanwhile.
     */
    stepSpin?: 'auto' | boolean;
  };
  debug?: Record<string, unknown> & {
    /**
     * The debug build's run-time checks (default true): they name a game's mistakes in the console while it runs
     * (docs/guide/COMMON_MISTAKES.md). false turns them off. The production bundle has none.
     */
    checks?: boolean;
    /**
     * For GPU profilers (WebGPU, default false): the device also requests Chrome's
     * 'chromium-experimental-timestamp-query-inside-passes' when the adapter has it (Chrome exposes it behind flags),
     * so a tool can time each draw. The engine writes no timestamp itself.
     */
    gpuTimestampsInsidePasses?: boolean;
    /**
     * Pre-render skips packing a frame while it is more than one frame ahead of Pixi (default true, the game's setting).
     * false (a bench's switch) lets it do every frame's work however slowly Pixi draws, so its step is measured over every
     * frame of the window.
     */
    preRenderBackpressure?: boolean;
    /**
     * The opaque pass for binary sprites: their solid pixels drawn first, nearest first, with the depth test, wherever
     * it spares more fill than it costs. 'auto' (default) draws it on every GPU but Intel's integrated ones and
     * tile-based ones (Apple, mobile), read from the renderer's name: those draw slower with it. true draws it on every
     * GPU, false on none, to time a GPU with and without it.
     */
    opaquePass?: boolean | 'auto';
  };
  /** Pre-render worker keys (src/util/configDefaults.js PRE_RENDER_DEFAULTS). */
  preRender?: Record<string, unknown> & {
    /**
     * The sprites' viewport test. null (the default): automatic, skipped while the unturned camera's cull box (the view and
     * its margin) holds the whole world, so every sprite in it is queued (BunnyMark: the world is the window). true: never
     * cull, every sprite is queued, off-screen too. false: always cull. Particles, decorations, bullets and lights cull anyway.
     */
    skipCull?: boolean | null;
    /**
     * Which worker builds the sprites' GPU rows (docs/guide/CHOOSING_WORKERS.md). 'pixi' (the default): the Pixi worker;
     * 'preRender': the pre-render worker, and Pixi only uploads what it wrote. The same picture either way.
     */
    packGpuSprites?: 'pixi' | 'preRender';
    /**
     * Which worker runs the painter (renderer.ySort's order). Left out: the worker that packs; 'none': emit order. It must
     * be the packing worker or 'none' (anything else throws at load); without renderer.ySort it is 'none'.
     */
    sortSprites?: 'none' | 'pixi' | 'preRender';
  };
};

export interface DebugFlagConstants {
  readonly SHOW_COLLIDERS: 0;
  readonly SHOW_VELOCITY: 1;
  readonly SHOW_ACCELERATION: 2;
  readonly SHOW_NEIGHBORS: 3;
  readonly SHOW_SPATIAL_GRID: 4;
  readonly SHOW_ENTITY_INFO: 5;
  readonly SHOW_LIGHTS: 6;
  readonly SHOW_FPS_GRAPH: 7;
  readonly SHOW_PROFILER: 8;
  readonly SHOW_ENTITY_INDICES: 9;
  readonly SHOW_ACTIVE_ONLY: 10;
  readonly SHOW_DEBUG_DRAWS: 11;
  readonly SHOW_SELECTED_ENTITY: 12;
  readonly SHOW_SLEEPING_ENTITIES: 13;
  readonly SHOW_SLEEPING_CELLS: 14;
  readonly SHOW_COLLISION_CANDIDATES: 15;
  readonly SHOW_JOINTS: 16;
  readonly SHOW_ENTITY_ORIGINS: 17;
  readonly SHOW_MESHES: 18;
  /** The 3D world drawn over the game: one bit a layer (volumes 1, cards 2, solids 4, lights 8, lathes 16, heights 32). */
  readonly SHOW_WORLD_3D: 19;
}

export interface DebugFlagsPalette {
  collider: number;
  trigger: number;
  velocity: number;
  acceleration: number;
  neighbor: number;
  grid: number;
  text: number;
}

/** A layer of the 3D world view (DebugFlags.showWorld3d). */
export type DebugWorld3dLayer = 'volumes' | 'cards' | 'solids' | 'lights' | 'lathes' | 'heights';

export interface DebugFlagsEnableOptions {
  colliders?: boolean;
  velocity?: boolean;
  acceleration?: boolean;
  neighbors?: boolean;
  spatialGrid?: boolean;
  entityInfo?: boolean;
  lights?: boolean;
  fpsGraph?: boolean;
  entityIndices?: boolean;
  activeOnly?: boolean;
  debugDraws?: boolean;
  sleepingEntities?: boolean;
  sleepingCells?: boolean;
  joints?: boolean;
  entityOrigins?: boolean;
  meshes?: boolean;
  /** The 3D world drawn over the game: true every layer, false none, a layer's name, a list of names, or a mask. */
  world3d?: boolean | number | DebugWorld3dLayer | DebugWorld3dLayer[];
}

export interface DebugFlagsStateSnapshot {
  colliders: boolean;
  velocity: boolean;
  acceleration: boolean;
  neighbors: boolean;
  spatialGrid: boolean;
  entityInfo: boolean;
  lights: boolean;
  fpsGraph: boolean;
  entityIndices: boolean;
  activeOnly: boolean;
  debugDraws: boolean;
  sleepingEntities: boolean;
  sleepingCells: boolean;
  joints: boolean;
  entityOrigins: boolean;
  meshes: boolean;
  /** Whether any layer of the 3D world is on (getWorld3dLayers says which). */
  world3d: boolean;
}

export interface QuerySystemPrecomputeComponentMap {
  Transform: typeof Transform;
  RigidBody: typeof RigidBody;
  Collider: typeof Collider;
  SpriteRenderer: typeof SpriteRenderer;
  MeshRenderer: typeof MeshRenderer;
  AdobeAnimComponent: typeof AdobeAnimComponent;
  LpcAnimComponent: typeof LpcAnimComponent;
  LightEmitter: typeof LightEmitter;
  ShadowCaster: typeof ShadowCaster;
  CAST_KIND: typeof CAST_KIND;
  CAST_VIEW: typeof CAST_VIEW;
  DirectionalSprite: typeof DirectionalSprite;
  FACING_FROM: typeof FACING_FROM;
  DIRECTION_NAMES: typeof DIRECTION_NAMES;
  FlashComponent: typeof FlashComponent;
  CameraInOutListener: typeof CameraInOutListener;
  CollisionListener: typeof CollisionListener;
  Grab: typeof Grab;
  PlayerInput: typeof PlayerInput;
}

export interface QuerySystemSharedBuffersResult {
  queryResultsSAB: SharedArrayBuffer;
  queryVersionSAB: SharedArrayBuffer;
}

export interface DebugUIOptions {
  updateInterval?: number;
  defaultOpen?: string | null;
}

/** Mutable 2D vector used as output by several static APIs. */
export interface Vec2Mutable {
  x: number;
  y: number;
}

export interface CameraFollowTarget {
  x: number;
  y: number;
}

export interface CameraViewportBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface RayHitInfo {
  hit: boolean;
  entityIndex: number;
  distance: number;
  hitX: number;
  hitY: number;
  /** ColliderFixture index, or −1 when the hit is the primary shape. */
  fixtureIndex?: number;
  /** The unit normal of the surface at the hit, out of the shape (Box2D's castRayClosest normal), set by {@link Ray.hitNormal}; 0 on a miss. */
  normalX?: number;
  normalY?: number;
}

export interface RayLinecastResult {
  blocked: boolean;
  entityIndex: number;
  distance: number;
}

export interface RayMultiHitEntry {
  entityIndex: number;
  distance: number;
  hitX: number;
  hitY: number;
  fixtureIndex?: number;
}

export interface NavGridSABConfig {
  maxFlowfields: number;
  maxPaths: number;
  maxPathLength: number;
  cellSize: number;
}

export interface NavGridInitMetadata {
  worldWidth?: number;
  worldHeight?: number;
}

export interface NavGridStaticFlowfieldInput {
  gridWidth: number;
  gridHeight: number;
  cellSize: number;
  vectors: Int8Array | ArrayLike<number>;
}

export interface NavGridSerializableStaticFlowfield {
  gridWidth: number;
  gridHeight: number;
  cellSize: number;
  vectors: Int8Array;
}

export interface NavGridGridInfo {
  width: number;
  height: number;
  cellSize: number;
  totalCells: number;
}

export interface NavGridCachedFlowfieldEntry {
  slotIndex: number;
  targetCell: number;
  targetX: number;
  targetY: number;
  lastUsedFrame: number;
}

export interface NavGridCachedPathEntry {
  slotIndex: number;
  fromCell: number;
  toCell: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  length: number;
  lastUsedFrame: number;
}

export interface NavGridFlowfieldVisualization {
  targetCell: number;
  vectors: Int8Array;
  gridWidth: number;
  gridHeight: number;
  cellSize: number;
}

export interface GridInitializeBuffers {
  gridBuffer?: SharedArrayBuffer;
  neighborBuffer?: SharedArrayBuffer;
  cellSleepingBuffer?: SharedArrayBuffer;
}

export interface GridInitializeMetadata {
  cellSize?: number;
  gridWidth?: number;
  gridHeight?: number;
  gridCols?: number;
  gridRows?: number;
  maxNeighbors?: number;
  maxEntitiesPerCell?: number;
  rowsPerBlock?: number;
}

/**
 * An entity type's `static neighborAggregates`: what the spatial workers write in {@link NeighborAggregates}
 * with each neighbour list of an entity of that type. Every key is optional; ask only for what the type's code reads.
 * `ofType` is an entity class of the scene (its own slots; not a parent class): only neighbours of that type count.
 * In an import cycle, write the property as a static getter so the class it names is defined when the scene reads it.
 */
export interface NeighborAggregatesConfig {
  /**
   * false: no code reads this type's neighbour list (Grid.getNeighbor, this.neighborCount), only NeighborAggregates. The spatial
   * workers then gather only what the separation sums, and look for the nearest apart, as far as the visualRange: much cheaper in
   * a crowd. It saves nothing with a cohesion, or a separation without a radius, which sum the whole visualRange. Default true.
   */
  list?: boolean;
  /** The push away from the neighbours: NeighborAggregates.separationX/Y/Count. */
  separation?: {
    /** Neighbours closer than this push (px); default Infinity: the whole list. */
    radius?: number;
    /** A neighbour closer than this pushes as if it were this far (px): no rocketing at contact. Default 0. */
    floor?: number;
    /** 'linear' scales each push by 1 - d² / radius² (needs a radius); default 'none'. */
    falloff?: 'none' | 'linear';
    ofType?: typeof GameObject;
  };
  /** The centroid of the neighbours at minDistance or more: NeighborAggregates.centroidX/Y, cohesionCount. */
  cohesion?: {
    /** Neighbours closer than this are left out (px), as Boids' separation range; default 0. */
    minDistance?: number;
    /** Also average their RigidBody velocities (NeighborAggregates.averageVelocityX/Y); needs physics. */
    velocity?: boolean;
    ofType?: typeof GameObject;
  };
  /**
   * The `count` nearest within the visualRange, nearest first: NeighborAggregates.nearestIndex/DistanceSq/Count. Right even when
   * the list was cut at spatial.maxNeighbors.
   */
  nearest?: {
    /** 1 to 16; default 1. */
    count?: number;
    ofType?: typeof GameObject;
  };
}

/**
 * Per entity index, the aggregates of its neighbour list its type asks for ({@link NeighborAggregatesConfig}),
 * written by the spatial workers with the list (as old as it), from the positions they searched with (collider
 * centres). Neighbours within 1 px push nothing. An output no type of the scene asks for is an empty array.
 */
export declare class NeighborAggregates {
  /** Sum over the separation group of (entity - neighbour) / max(d², floor²), times the falloff. */
  static separationX: Float32Array;
  static separationY: Float32Array;
  static separationCount: Uint16Array;
  /** Centroid of the cohesion group (0 when cohesionCount is 0). */
  static centroidX: Float32Array;
  static centroidY: Float32Array;
  static cohesionCount: Uint16Array;
  /** The cohesion group's average RigidBody velocity, px/s (cohesion.velocity). */
  static averageVelocityX: Float32Array;
  static averageVelocityY: Float32Array;
  static nearestCount: Uint16Array;
  /** nearestSlots per entity from nearestOffset(i): entity indices, nearest first. */
  static nearestIndex: Int32Array;
  /** Their squared distances (float32), in the same slots. */
  static nearestDistanceSq: Float32Array;
  /** Slots per entity: the largest nearest.count of the scene's types (0: none asks). */
  static nearestSlots: number;
  /** Entity i's first slot in nearestIndex and nearestDistanceSq. */
  static nearestOffset(i: number): number;
}

export interface GridCellSleepingStats {
  totalCells: number;
  sleepingCells: number;
  awakeCells: number;
  sleepingPercentage: string;
  awakePercentage: string;
}

export interface TileMapTilesetInfo {
  firstgid: number;
  columns: number;
  tileWidth: number;
  tileHeight: number;
}

export interface TileMapLayerMeta {
  name: string;
  index: number;
  visible: boolean;
  opacity: number;
}

export interface TileMapSerializedMeta {
  id: number;
  name: string;
  mapWidth: number;
  mapHeight: number;
  tileWidth: number;
  tileHeight: number;
  layers: TileMapLayerMeta[];
  tilesets: TileMapTilesetInfo[];
}

export interface TileMapSerializableData {
  sabs: Record<string, SharedArrayBuffer>;
  metadata: Record<string, TileMapSerializedMeta>;
}

export interface TileMapLoadedEntry {
  data: Record<string, unknown>;
  tilesetBitmap?: ImageBitmap;
}

export interface SoundManagerMetrics {
  activeSlots: number;
  maxSlots: number;
  loadedSounds: number;
  dropped: number;
  mixGain: number;
  masterVolume: number;
  muted: boolean;
  state: AudioContextState | 'closed';
  sampleRate: number;
  baseLatency: number;
  outputLatency: number;
}

export interface SoundManagerSlotSABConfig {
  sab: SharedArrayBuffer;
  maxSlots: number;
}

/** A mixer channel from `SoundManager.channel(name)`: its words live in a shared buffer, so any thread reads and writes them. */
export interface AudioChannel {
  readonly name: string;
  /** 0..1. */
  volume: number;
  /** -1..1. */
  pan: number;
  muted: boolean;
  /** The channel compressor's linear gain; 1 = not cutting. */
  readonly reduction: number;
  /** A low-pass at run time, Hz (0: open); the lower of it and zoomedOutCutoffHz's rule is heard. */
  cutoffHz: number;
  /** Fade its voices out (about 10 ms), keeping their place; a play on it returns -1 until resume(). */
  pause(): void;
  /** Fade its voices back in where they were. */
  resume(): void;
  readonly paused: boolean;
}

export interface AdobeAnimClipBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  halfW: number;
  halfH: number;
}

export interface AdobeAnimAssetBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface AdobeAnimSerializedClip {
  id?: number;
  name?: string;
  clipNames?: string[];
  clipNameToId?: Record<string, number>;
  clipFrameStart?: number[];
  clipFrameCount?: number[];
  clipFrameRate?: number[];
  assetBoundsMinX?: number;
  assetBoundsMinY?: number;
  assetBoundsMaxX?: number;
  assetBoundsMaxY?: number;
  clipBoundsMinX?: number[];
  clipBoundsMinY?: number[];
  clipBoundsMaxX?: number[];
  clipBoundsMaxY?: number[];
  clipBoundsHalfW?: number[];
  clipBoundsHalfH?: number[];
  framePieceStart?: number[];
  framePieceCount?: number[];
  /** By layer (a frame's run: framePieceStart, framePieceCount): its piece and its placement. */
  layerPiece?: Uint16Array | Uint32Array;
  layerPlace?: Uint16Array | Uint32Array;
  /** By piece: its frame in the big atlas, and the point it turns about (x, y as fractions of its picture). */
  pieceTextureId?: Uint32Array;
  pieceAnchor?: Float32Array;
  /** By placement, 7 each: x, y, the turn's cosine and sine, scaleX, scaleY, alpha. One table for the scene's characters. */
  places?: Float32Array;
}

export interface AdobeAnimSerializedBundle {
  assetNames: string[];
  assets: Record<string, AdobeAnimSerializedClip>;
}

/** An atlas described by name, as TexturePacker does: what the debug views show (`scene.bigAtlasJson`). */
export interface BigAtlasJson {
  frames: Record<string, unknown>;
  animations: Record<string, string[]>;
  meta: BigAtlasJsonMeta;
}

export interface BigAtlasJsonMeta {
  format?: string;
  /** The texture array's size: its largest page's. */
  size?: { w: number; h: number };
  /**
   * The atlas's pages, a layer each of one texture array (one while the atlas fits
   * assets.maxAtlasWidth x maxAtlasHeight); a frame on a page past the first says which (its json frame's `page`).
   */
  pages?: Array<{ w: number; h: number }>;
  scale?: number;
  /** Proxy sheet metadata for spritesheet name → bigAtlas prefixed lookups */
  proxySheets?: Record<string, unknown>;
  /** Static texture names registered as spritesheet IDs */
  individualTextures?: string[];
  /** The atlas has a twin page (a sheet brought a heightMap, normalMap or reliefMap). */
  maps?: boolean;
  /** The twin page's own size; each frame with maps has its window in it (its json frame's `maps`). */
  mapsSize?: { w: number; h: number };
  /** The twin page's format, when it is not 'heightAndNormal'. */
  mapsFormat?: 'heightOnly' | 'normalOnly';
  /** A sheet of the atlas is unshaded (its frames say so: their json frame's `unshaded`). */
  unshaded?: boolean;
}

/**
 * A baked atlas, from the debug UI's Scene tab (Atlas, Bake). The scene fetches these files (and the other pages and the maps that `data`
 * names beside it) and none of the textures, spritesheets and characters declared with it: those are what it was baked
 * from. A scene whose declaration changed since warns and draws the baked ones.
 */
export interface SceneBigAtlasAsset {
  /** `bigAtlas.bin`: where everything is, and the characters' animations. One of another engine version does not load. */
  data: string;
  /** Its first page: `bigAtlas.webp` (or `.png`). */
  image: string;
}

/** One direction's animation: its name, or `{ anim, flipX }` to draw it mirrored. */
export type SpriteDirectionEntry = string | { anim: string; flipX?: boolean };

/**
 * A directionless animation's directions. Keys are direction names (`right`, `downRight`, `down`,
 * `downLeft`, `left`, `upLeft`, `up`, `upRight`) or radians of the world (0 east, π/2 south: y down; a key is a string,
 * so write `[Math.PI / 4]: 'walk_se'`); `mirrorX: true` mirrors each drawn heading a into π - a where the sheet has none.
 * A sheet with an {@link SceneSpritesheetAsset.artCamera} gives radians on the floor it was drawn on: the frame drawn is
 * the one that points where the facing does on the screen. Or the count form for renders: `count`
 * directions from `startAngle` (radians, default 0), clockwise on the screen unless `clockwise: false`, each the
 * animation `anims` names with `{i}` replaced by its number.
 */
export type SpriteDirectionGroup =
  | ({ mirrorX?: boolean } & Record<string, SpriteDirectionEntry | boolean | undefined>)
  | { count: number; startAngle?: number; clockwise?: boolean; anims: string };

export interface SceneSpritesheetAsset extends Record<string, unknown> {
  /**
   * The sheet's json. For the 3D light mode it may carry `directions` (at its top or in its `meta`, as below) and, in its
   * `meta`: `unshaded: true`, `artCamera: { floorScaleY, heightScaleY }` (as {@link artCamera}; the assets entry's wins),
   * `shadowCast: { sun: 'sprite' }` (or `light3d: { cast: { sun: 'sprite' } }`: its renders cast their card for the sun
   * instead of their solid) and `footprints` (or `light3d.footprints`: a floor
   * polygon a frame: its render casts its solid swept north to it, each cell at its own height).
   */
  json?: string;
  png?: string;
  excludeAnimations?: string[];
  /**
   * The sheet's directions, for DirectionalSprite: directionless names → their directions. Without it, the sheet's own
   * json `directions`, else its animations named `<name>_<direction>` (walk_up, walk_left…). `false`: none.
   */
  directions?: Record<string, SpriteDirectionGroup> | false;
  /**
   * A twin of the sheet (same frames, same places) with each pixel's height above the floor: R·256 + G in 1/64
   * px, or `{ png, maxHeight }` for a greyscale picture whose white is `maxHeight` px (black is the floor). With
   * lighting, the sheet's sprites are lit as the surface it says (and the normals come from it when there is no
   * normalMap or reliefMap).
   */
  heightMap?: string | { png: string; maxHeight: number };
  /**
   * A twin of the sheet with each pixel's normal, RGB in the camera's space: x right, y up, z out of the screen
   * (OpenGL's convention, green up; DirectX's is not supported). Without a heightMap the pixels stand where the sprite's
   * `surface` puts them (a card on its foot, or the floor). The normals mirror and turn with the sprite.
   */
  normalMap?: string;
  /**
   * A greyscale twin of how far the shape bulges, not how high it is above the floor (what many 2D tools
   * give): white bulges `strength` px (default 8). It gives normals only: the height is the heightMap's, else the
   * sprite's `surface`. A normalMap's normals win over it.
   */
  reliefMap?: string | { png: string; strength?: number };
  /**
   * The camera the sheet's pictures and maps were drawn for, both positive. Its heights are scaled at load
   * by its heightScaleY over the scene's (config.camera), so a pixel rises on the scene's screen as on the art's. The card a
   * render casts is worked out on the floor it was drawn on (its floorScaleY).
   * Or `meta.artCamera` in its json; this one wins. Left out: the scene's own camera.
   */
  artCamera?: { floorScaleY: number; heightScaleY: number };
  /**
   * The frames are drawn in the camera's projection (or the artCamera's) and each shows a prism (a building, a
   * crate): at load each frame's footprint and height are read from its picture and its height and normal maps made, so it
   * casts its solid and takes light as one, as a render with maps does. Eaves, cornices and awnings that jut out are not
   * read as walls. A pitched roof is cut flat at the eaves and an L-shaped plan keeps the wing its front edge draws
   * (setBox, addLevel, setHull stay the exact tools). A frame seen front-on (a wall within 3° of facing the camera) gets no
   * prism and the sheet warns, naming it. Needs a camera that shows height; a
   * sheet with maps of its own keeps them. Default false.
   */
  isometricPrism?: boolean;
  /**
   * No light touches the sheet's pixels: no shading, no shadows, no night. Each opaque pixel keeps its own
   * colour, still drawn in the painter's order, so what stands in front hides it. It lights nothing around it. Or
   * `unshaded: true` in its json's meta. Default false.
   */
  unshaded?: boolean;
}

/** A tilemap (`assets.tilemaps`): its Tiled JSON, its tileset, and the tileset's maps for the light. */
export interface SceneTilemapAsset {
  json: string;
  png: string;
  /**
   * A twin of the tileset (same tiles, same places) with each pixel's normal as the floor lies: RGB, x
   * right, y up the picture, z out of the floor (green up, as a sheet's normalMap). With lighting, the floor drawn from
   * these tiles under the entities takes each lamp's and the sun's light with that relief. A tile's flips turn its
   * normals with it. Wins over a heightMap.
   */
  normalMap?: string;
  /**
   * A twin of the tileset with each pixel's height: R·256 + G in 1/64 px, or `{ png, maxHeight }` for
   * a greyscale picture whose white is `maxHeight` px (as a sheet's heightMap). Its slopes inside each tile give the
   * floor's normals; the floor itself stays at height 0.
   */
  heightMap?: string | { png: string; maxHeight: number };
}

/** One `.lpc` character of `assets.LpcCharacters`. */
export interface SceneLpcCharacterAsset {
  /** The `.lpc` file. */
  url: string;
  /** Actions of the file not to load (`play()` of one warns once and keeps what plays). Default: none, all load. */
  excludedActions?: string[];
}

export interface SceneAssetsManifest {
  /** A bake of the textures, spritesheets and characters below, loaded in their place. */
  bigAtlas?: SceneBigAtlasAsset;
  textures?: Record<string, string>;
  spritesheets?: Record<string, SceneSpritesheetAsset>;
  AdobeAnimateAnimations?: Record<string, Record<string, unknown>>;
  /**
   * Characters from the character generator (`.lpc` files), played with `LpcAnimComponent`: name → `{ url,
   * excludedActions? }`. Every action of the file loads unless `excludedActions` names it; a piece that only left-out
   * actions draw takes no room in the atlas. See the guide's "Characters from the generator".
   */
  LpcCharacters?: Record<string, SceneLpcCharacterAsset>;
  tilemaps?: Record<string, SceneTilemapAsset>;
  /**
   * Static flowfields: name → URL of a binary flowfield (`.bin`, WeedJS's "WEFF" format, used as it
   * comes) or a JSON one. The format is read from the file's first bytes. See the guide's
   * "Static flowfields".
   */
  flowfields?: Record<string, string>;
  /** name → the file's URL, or `{ webgl, webgpu }`: the file for each renderer backend (the scene's backend must have its entry). */
  shaders?: Record<string, string | { webgl?: string; webgpu?: string }>;
  /**
   * The scene's own files (a level, a map, a binary table it reads itself), fetched with the other assets and
   * handed over as `scene.files` before preload(): name → URL (its bytes, an ArrayBuffer), or
   * `{ url, as: 'arrayBuffer' | 'text' | 'json', decompress: 'gzip' }` (gunzipped when the body is gzip). A file that
   * does not load stops the scene's load with its URL.
   */
  files?: Record<string, string | SceneFileAsset>;
  [key: string]: unknown;
}

/** One of a scene's own files (SceneAssetsManifest.files). */
export interface SceneFileAsset {
  url: string;
  /** How the body is handed over: its bytes (default), its text or its parsed JSON. */
  as?: 'arrayBuffer' | 'text' | 'json';
  /** 'gzip': gunzipped when the body is gzip (a server that sent it with Content-Encoding decoded it already). */
  decompress?: 'gzip';
}

/** Single value or `{ min, max }` range (engine `randomRange`). */
export type WeedNumOrRange = number | { min: number; max: number };

/** Over-life op: endpoints sampled once at spawn (number or nested {min,max}). */
export type WeedParticleOp =
  | WeedNumOrRange
  | {
      from?: WeedNumOrRange;
      to?: WeedNumOrRange;
      start?: WeedNumOrRange;
      end?: WeedNumOrRange;
      ease?: ParticleEase;
    };

/** Tint: number | spawn {min,max} | from/to over life. */
export type WeedParticleColorOp =
  | number
  | { min: number; max: number }
  | {
      from?: number | { min: number; max: number };
      to?: number | { min: number; max: number };
      start?: number | { min: number; max: number };
      end?: number | { min: number; max: number };
      ease?: ParticleEase;
    };

/**
 * The keys of {@link ParticleEmitter.emit} and {@link ParticleEmitter.define}. Every number is a value or a `{ min, max }`
 * range each particle draws its own from; what changes over a life (`scale`, `alpha`, `tint`, `rotation`,
 * `angularVelocity`) may also be `{ from, to, ease }`. Units: x, y, z world px; vx, vy, vz, speed px/s; gravity px/s²;
 * drag 1/s; lifespan, delay, fadeOnTheFloor ms; angleXY, rotation, spread radians; angularVelocity rad/s. They are
 * converted for the GPU once (at define, or once per literal emit), never per particle or frame. A key neither emit nor
 * define knows throws a TypeError, with the key it may have meant.
 */
export interface ParticleEmitConfig {
  /**
   * The layer that holds the particles: the name of a `LAYER_KIND.PARTICLES` layer (or its id). Default: the entities'
   * layer, drawn among the sprites (sorted by the y of its floor with `renderer.ySort`, else after the sprites), whose
   * capacity is the scene's `particle.maxParticlesPerThread`.
   */
  layer?: string | number;
  /**
   * No height and no floor: `gravity` (default 0) pulls on `vy`, and the particle is drawn where its y is. `z`, `vz` and the
   * floor's keys are ignored (a dev check warns). Default false.
   */
  flat?: boolean;
  /** How many (rounded). A range draws one number for the emit. Default 1. */
  count?: WeedNumOrRange;
  /** Where, world px (y down the screen). In a preset: counted from the emit's x. Default 0. */
  x?: WeedNumOrRange;
  /** Where, world px. In a preset: counted from the emit's y. Default 0. */
  y?: WeedNumOrRange;
  /**
   * Height above the floor, px, positive up (as `Transform.z`). The particle is drawn z times the camera's `heightScaleY`
   * above its place on the floor, and stands among the sprites by the y of that place. One that starts at 0 or below with
   * no `vz` lies on the floor; with `vz` above 0 it takes off. In a preset: counted from the emit's z. Ignored if `flat`. Default 0.
   */
  z?: WeedNumOrRange;
  /**
   * With numbers for `x` and `y`: the `count` particles stand evenly along the line from (x, y) to (toX, toY), at
   * i/(count+1) of it, both ends left out. In a preset: counted from the emit's x.
   */
  toX?: number;
  /** See `toX`. In a preset: counted from the emit's y. */
  toY?: number;
  /** The heading of `speed`: a unit direction (its length multiplies the speed). An emit's own dirX and dirY (emitPreset's) take its place. */
  dirX?: number;
  /** See `dirX`. */
  dirY?: number;
  /** px/s along a heading (`dirX` and `dirY`, or `angleXY`). With no heading it does nothing. */
  speed?: WeedNumOrRange;
  /** The heading of `speed` in radians: 0 is +x, positive turns towards +y (down the screen). */
  angleXY?: WeedNumOrRange;
  /** With a heading from `dirX` and `dirY`: each particle is turned by up to this many radians either side. A range is the angle itself. Default 0. */
  spread?: WeedNumOrRange;
  /** px/s along x, for particles with no `speed` and heading. Default 0. */
  vx?: WeedNumOrRange;
  /** px/s along y (down the screen), for particles with no `speed` and heading. Default 0. */
  vy?: WeedNumOrRange;
  /** px of height a second, positive up. Ignored if `flat`. Default 0. */
  vz?: WeedNumOrRange;
  /** px/s². Positive pulls down (it takes from `vz`; if `flat`, it adds to `vy`), negative floats up. Default 540; flat 0. */
  gravity?: number;
  /** Air drag, 1/s: velocities decay as e^(-drag·t). Default 0. */
  drag?: WeedNumOrRange;
  /** ms each particle lives. `Infinity`, or anything past 17 minutes, has no end; at 0 or less it is never drawn. Default 1000. */
  lifespan?: WeedNumOrRange;
  /** Each particle is born this many ms after the emit: a range makes a column that keeps coming. Default 0. */
  delay?: WeedNumOrRange;
  /** Size of the picture, both axes, or over its life. Default 1. */
  scale?: WeedParticleOp;
  /** Width of the picture; with `scaleY` and no `scale`, a stretched picture. Default 1. */
  scaleX?: WeedParticleOp;
  /** Height of the picture. Default 1. */
  scaleY?: WeedParticleOp;
  /** Opacity, or over its life. Default 1. */
  alpha?: WeedParticleOp;
  /** Colour 0xRRGGBB multiplied over the picture: a number, a `{ min, max }` pair drawn between, or over its life. Default 0xffffff. */
  tint?: WeedParticleColorOp;
  /**
   * The particle lights the floor around it, in its own tint and alpha: the light's reach in world px, up to 1024. Needs
   * `lighting: { enabled: true, particleLights: true }` in the scene's config (off: it does nothing, and a dev check warns
   * once). Every particle of the emit lights. Default 0.
   */
  lightRadius?: WeedNumOrRange;
  /**
   * A streak: the picture is stretched from where the particle was this many ms ago to where it is (its left edge at the
   * tail, its right at the head), as thick as its height times `scale`, facing its flight: `rotation`, `angularVelocity` and
   * `faceDirection` are left out. The tail follows the same flight, bounces and all; a streak that stops shrinks to nothing.
   * Default 0: no streak.
   */
  streakMs?: number;
  /**
   * No light touches it: no shading, no night (as `SpriteRenderer.unshaded`). Counts where it stands among the entities (no
   * `layer`, or a layer of `sortWithEntities`) in a lit scene that draws the unshaded pass (`lighting.unshaded`, or a scene
   * with bullets). Default false.
   */
  unshaded?: boolean;
  /** Radians, clockwise on screen, or over its life. With `faceDirection` or `rotC` and `rotS`: counted from that facing. Default 0. */
  rotation?: WeedParticleOp;
  /** Spin, radians per second, or over its life; goes on from `rotation`. Default 0. */
  angularVelocity?: WeedParticleOp;
  /**
   * Each sprite is turned to the heading its particle is launched along: with a `speed`, `dirX` and `dirY` (with their
   * `spread`) or `angleXY`; with no speed, `dirX` and `dirY`, else its `vx`, `vy`. `rotC` and `rotS` take its place.
   */
  faceDirection?: boolean;
  /** With `rotS`: a cosine you already have, the sprite's facing, no trigonometry. */
  rotC?: number;
  /** With `rotC`: a sine you already have. */
  rotS?: number;
  /** Mirror the picture. Default false. */
  flipX?: boolean;
  /** Mirror the picture. Default false. */
  flipY?: boolean;
  /** A texture name, or a list of up to 8 names (the rest are left out): each particle takes one at random. Default: a white circle. */
  texture?: string | readonly string[];
  /** With `animation`: the spritesheet whose frame is drawn. With only one of them the particles draw `texture`. */
  spritesheet?: string;
  /** With `spritesheet`: the animation whose frame is drawn. */
  animation?: string;
  /**
   * That frame of the animation (default 0; a negative one counts from the end), or a list of up to 8 frames (the rest are
   * left out) cycled over the particle's life (`anim: 'random'`: one each).
   */
  frame?: number | readonly number[];
  /** With a list of frames: 'cycle' (default) or 'random', one of them for each particle. */
  anim?: 'cycle' | 'random';
  /** Rebounds at the floor before it lands, 0 to 15. Ignored if `flat`. Default 0. */
  bounces?: WeedNumOrRange;
  /** The share, 0 to 1, of its speed in height a rebound keeps (kept to hundredths). Default 0.5. */
  bounciness?: WeedNumOrRange;
  /** The share, 0 to 1, of its ground speed a rebound keeps (kept to hundredths). Default 0.7. */
  bounceFriction?: WeedNumOrRange;
  /** At the floor it is stamped into the decals where it landed, as it looked then, and is gone (needs `particle.decals`). Default false. */
  stayOnTheFloor?: boolean;
  /** At the floor it is gone at once. Default false. */
  despawnOnGroundContact?: boolean;
  /**
   * At the floor it fades out over this many ms (kept in steps of 16, up to 65 520), then is gone. Default 0. With none of
   * the three it rests there until its lifespan ends.
   */
  fadeOnTheFloor?: number;
  /** How the stain of a particle that stays blends with the floor: 0 normal, 1 multiply ({@link DECAL_STAMPS_BLEND_MODE}). Default 0. */
  blendMode?: number;
}

/** An ease: a {@link PARTICLE_EASE} value (particles' over-life ops and Tween). Anything else throws. */
export type ParticleEase = (typeof PARTICLE_EASE)[keyof typeof PARTICLE_EASE];

/** Properties {@link Tween.to} can animate. */
export interface TweenProps {
  /** Sprite alpha, or mesh alpha when the entity has no sprite. */
  alpha?: number;
  /** 0xRRGGBB, lerped per channel. Sprite, or mesh when no sprite. */
  tint?: number;
  /** Sprite only (ignored on a mesh). */
  scaleX?: number;
  /** Sprite only (ignored on a mesh). */
  scaleY?: number;
  /** Transform x. Refused on a dynamic RigidBody (then only paint props run). */
  x?: number;
  /** Transform y. Refused on a dynamic RigidBody. */
  y?: number;
}

/** Scene tween pool (slot count is `config.tween.maxTweens`). */
/**
 * Tween.to / toZoom options: these three. Any other key throws at the call, before anything is written. An entity hears
 * its tweens end through `onTweenEnd(slot)` (or `static onTweenEnd(i, slot)`).
 */
export interface TweenOptions {
  /** ms before it starts; the from values are read when Tween.to is called. */
  delay?: number;
  /** Extra cycles after the first; -1 or Infinity = forever (until Tween.cancel). */
  repeat?: number;
  /** Every other cycle runs backwards. */
  yoyo?: boolean;
}

export declare class Tween {
  /** Slot count of the bound pool. 0 until bound. */
  static capacity: number;
  static bind(sab: SharedArrayBuffer | ArrayBuffer | null, count?: number, entityCount?: number): void;
  static unbind(): void;
  /**
   * Animate props of an entity over `ms`. `ms <= 0` applies the target values at once.
   * With two or more logic workers the tween may advance on a different worker than the entity's
   * `tick`: do not tween a prop the entity's own `tick` also writes (reading it is fine).
   * @returns the slot, or -1 (immediate, refused, pool full or nothing to animate). With
   * both xy and paint props two slots are used and the xy slot is returned when claimed.
   * When its last cycle ends the entity's `onTweenEnd(slot)` runs with this slot (not after a cancel or a despawn).
   */
  static to(entityIndex: number, props: TweenProps, ms: number, ease?: ParticleEase, options?: TweenOptions): number;
  /**
   * Tween `Camera.targetZoom`. `ms <= 0` sets it at once and returns -1. Its end calls no hook.
   */
  static toZoom(zoom: number, ms: number, ease?: ParticleEase, options?: TweenOptions): number;
  /** Cancel live tweens of an entity; `kind` is 0 paint, 1 xy, 2 zoom, omitted = all. */
  static cancel(entityIndex: number, kind?: number | null): void;
  /** Advance this worker's slot block by `dt` ms. Returns live slots advanced. */
  static tick(dt: number, workerIndex?: number, workerCount?: number): number;
}

/** Scene clock on a shared Float32. 1 = real time, 0 = hitstop, max 4. */
export declare class Time {
  static view: Float32Array | null;
  static bind(sab: SharedArrayBuffer | ArrayBuffer | null): void;
  static unbind(): void;
  /** Sanitized (non-finite = 1, <= 0 = 0, clamped to 4). 1 when unbound. The setter is a no-op when unbound. */
  static get scale(): number;
  static set scale(value: number);
  /** `simMs * Time.scale`. */
  static scaleSimMs(simMs: number): number;
  /**
   * The scene's sim clock in ms, the same in every thread: 0 at scene start, advanced once per main-thread frame by
   * the scaled frame time, so a pause or a hitstop stops it. A main thread that gives no frame for 100 ms does not
   * hold it back: the workers carry it on at Time.scale. GPU particles age by it. A load goes on from the saved game's
   * time, so stamps taken from it (a last shot, a cooldown's end) keep their meaning after a load. 0 when unbound.
   */
  static get simNowMs(): number;
}

/** Particle ease ids (`PARTICLE_EASE` / `WEED.enums.PARTICLE_EASE`). */
export declare const PARTICLE_EASE: {
  readonly LERP: 0;
  readonly QUAD_IN: 1;
  readonly QUAD_OUT: 2;
  readonly QUAD_INOUT: 3;
  readonly CUBIC_IN: 4;
  readonly CUBIC_OUT: 5;
  readonly CUBIC_INOUT: 6;
  readonly EXPO_IN: 7;
  readonly EXPO_OUT: 8;
  readonly EXPO_INOUT: 9;
  readonly BACK_IN: 10;
  readonly BACK_OUT: 11;
  readonly BACK_INOUT: 12;
  readonly BOUNCE_OUT: 13;
};

export interface FlashCreateConfig {
  x: number;
  y: number;
  /** Its height above the floor in px, as Transform.z (positive up): its light shines from elevation + z, its glow is drawn
   * z x heightScaleY higher; its pool stays on the floor under x, y. Default 0. */
  z?: number;
  /** ms. Default 100. */
  lifespan?: number;
  /** 0xRRGGBB. Default 0xffffff. */
  color?: number;
  /** Initial reach in px. Default 1000. */
  radius?: number;
  /** Times the colour and the glow. Default 1. */
  brightness?: number;
  /** Initial halo alpha, 0 = none. Default 0.2. */
  glow?: number;
  /** The halo's radius in px, as it shows (a compact glow); 0 sizes it from the light, about 0.14 of its radius. Default 0. */
  glowRadius?: number;
  /** Point shadows. Default true. */
  castShadows?: boolean;
  /**
   * Its source's height above the floor in px, as LightEmitter.elevation (plus its entity's Transform.z): with the
   * casters' heights it makes its shadows' length (at 0 on the floor it casts none), and it widens and flattens the pool.
   * Default 0.
   */
  elevation?: number;
  /** A cone's whole aperture in radians, as LightEmitter.coneAngle. Default 2π (round). */
  coneAngle?: number;
  /** 0..1, how much of the cone's edge fades. Default 0. */
  coneSoftness?: number;
  /** Radians, where the cone points, in the world's frame (a flash never turns). Default 0. */
  direction?: number;
  /** Radians the cone leans down from level, as LightEmitter.tilt. Default 0. */
  tilt?: number;
}

/** A flash preset's config: spawnIndex's keys, the position too optional (spawnPreset gives it). */
export type FlashPresetConfig = Partial<FlashCreateConfig>;

/** A flash preset: {@link Flash.define}'s id, for {@link Flash.spawnPreset} (per thread). */
export type FlashPreset = number & { readonly __flashPreset: true };

export interface DecorationSpawnConfig {
  x?: WeedNumOrRange;
  y?: WeedNumOrRange;
  texture?: string;
  scaleX?: WeedNumOrRange;
  scaleY?: WeedNumOrRange;
  rotation?: number;
  alpha?: WeedNumOrRange;
  tint?: number;
  anchorX?: number;
  anchorY?: number;
  /** Draw offset: the sprite draws at x + offsetX; it sorts and culls at x. */
  offsetX?: number;
  /** Draw offset: the sprite draws at y + offsetY; it sorts and culls at y. */
  offsetY?: number;
  /**
   * World px added to the y it sorts at (its y, or its parent's sort line when attached: the parent's y without a
   * sprite or with a feet-anchored one), not to the y it draws or culls at, and not turned with the parent. Default 0.
   */
  sortOffsetY?: number;
  /**
   * Horizontal shear of the scaled sprite about its anchor, x += skewX·y. Default 0. A sheared decoration
   * does not turn or sway: its `rotation` and `sway` are left out, and attached it hangs at parent + local, unturned
   * (`inheritParentRotation` off).
   */
  skewX?: number;
  /** Vertical shear, y += skewY·x: a wall seen at an angle (vertical lines stay vertical). Default 0. */
  skewY?: number;
  /**
   * With faceNormalY and faceNormalZ: this sprite is a flat face that looks that way, in the floor's space (x along the
   * screen, y across the floor towards the camera, z up; need not be unit length), and lights as a surface in 3D. There
   * is no switch: the scene's first face turns the faces' G-buffer on in a lit scene, and pixel depth with an oblique
   * camera (a face writes its plane's depth). Left out: no face.
   */
  faceNormalX?: number;
  faceNormalY?: number;
  faceNormalZ?: number;
  /** Px above the floor of the face at this decoration's position, 0 to 32767 (kept in 64ths of a px). Default 0. */
  faceHeight?: number;
  /**
   * The entity this decoration is part of (a house's walls and roofs), or its index: the light takes its pixels as that
   * entity's, so the entity's own shadow volume does not fall on them, and a decoration without a face or a height map
   * stands on the entity's foot (a tree's branches on its trunk's base) instead of lying where its pixels are. Default:
   * an attached decoration's parent, else none.
   */
  owner?: GameObject | number | null;
  sway?: boolean;
  /** Shear the sway instead of turning the sprite (it then ignores `rotation` and the parent's). */
  swaySkew?: boolean;
  swayAmplitude?: number;
  swayFrequency?: number;
  /** Layer name or id to render on. Omitted (and no `layers`) = the entities layer. */
  layer?: string | number;
  /** Layer names / ids; wins over `layer`. */
  layers?: string | number | Array<string | number>;
  /**
   * Its place among what shares its sort point (DECORATION_INNER_Z_MIN..MAX; negative draws behind an attached
   * decoration's parent). On a face, 0 is the wall and 1 to 7 what is stuck on it, in stacking order (a window, its lit
   * pane, a poster): the depth's tie on a shared plane. Default 0.
   */
  innerZ?: number;
  zIndex?: number;
  /**
   * The entity it hangs from: drawn where the parent is drawn, its localX/localY scaled and mirrored by the
   * parent's drawn scale and turned with it (inheritParentRotation), its picture scaled and mirrored with it. Past
   * decoration.maxAttachedDecorationsPerEntity the spawn returns -1.
   */
  parent?: number | null;
  localX?: number;
  localY?: number;
  inheritParentRotation?: boolean;
}

/**
 * spawnMany's config: spawn()'s, where x, y, texture, scaleX, scaleY, rotation, alpha, tint, sortOffsetY, skewX, skewY,
 * faceNormalX, faceNormalY, faceNormalZ, faceHeight, innerZ and owner may also be arrays (or typed arrays) with one value
 * per decoration. count then defaults to the first array's length.
 */
export interface DecorationSpawnManyConfig
  extends Omit<
    DecorationSpawnConfig,
    | 'x' | 'y' | 'texture' | 'scaleX' | 'scaleY' | 'rotation' | 'alpha' | 'tint' | 'sortOffsetY' | 'skewX' | 'skewY'
    | 'faceNormalX' | 'faceNormalY' | 'faceNormalZ' | 'faceHeight' | 'innerZ' | 'owner'
  > {
  count?: number;
  x?: WeedNumOrRange | ArrayLike<number>;
  y?: WeedNumOrRange | ArrayLike<number>;
  texture?: string | ArrayLike<string>;
  scaleX?: WeedNumOrRange | ArrayLike<number>;
  scaleY?: WeedNumOrRange | ArrayLike<number>;
  rotation?: number | ArrayLike<number>;
  alpha?: WeedNumOrRange | ArrayLike<number>;
  tint?: number | ArrayLike<number>;
  sortOffsetY?: number | ArrayLike<number>;
  skewX?: number | ArrayLike<number>;
  skewY?: number | ArrayLike<number>;
  faceNormalX?: number | ArrayLike<number>;
  faceNormalY?: number | ArrayLike<number>;
  faceNormalZ?: number | ArrayLike<number>;
  faceHeight?: number | ArrayLike<number>;
  innerZ?: number | ArrayLike<number>;
  owner?: GameObject | number | null | ArrayLike<GameObject | number | null>;
  /** With per-decoration arrays: receives each spawned decoration's pool index, in order. */
  out?: Int32Array | Uint32Array | number[];
}

/**
 * A bullet preset (BulletPool.define): what is the same for every shot of a weapon, its rules and its
 * look. A bullet is drawn as a GPU particle: a streak that grows out of the muzzle, keeps its length in flight and is gone
 * where it hit. A shot's position, height, velocity and shooter are BulletPool.spawnPreset's arguments.
 */
export interface BulletPresetConfig {
  /** 1 by default. */
  damage?: number;
  /** ms it flies when it hits nothing: 1000 by default (its reach is its speed times this). */
  lifespan?: number;
  /** Each shot's speed times this (1 by default), or a number drawn from { min, max } per shot. */
  speedFactor?: number | { min?: number; max?: number };
  /**
   * The collision layers it hits (`Collider.collisionLayer`, 0 to 31): it flies through a collider of any other. Every
   * layer by default; an empty list is none.
   */
  hits?: readonly number[];
  /**
   * How many targets it hits and goes through before the one that stops it, 0 to 255 (0 by default). Each hears its
   * onGotShot once. A wall stops it whatever is left: a chain and, with physics, a static body or a collider with no body.
   */
  pierce?: number;
  /** '_tracer' (the engine's tracer) by default; a texture or animation name, or a list (one drawn per shot). */
  texture?: string | string[];
  /** The streak's length in ms of flight: 100 by default; 0 draws the picture at its own size, facing its flight. */
  streakMs?: number;
  /** The picture's scale across the flight (and along it, with streakMs 0). */
  scale?: number;
  alpha?: number;
  tint?: number;
  /** Drawn at full brightness whatever the light (true by default): a tracer glows by night. */
  unshaded?: boolean;
  /** A light it carries (particles' lightRadius), in a scene whose lighting has particleLights. */
  lightRadius?: number;
  /** The particle layer it is drawn on: the entities' by default. */
  layer?: string | number;
}

/** BulletPool.spawn's one-off shot: a preset's keys and the shot's own. */
export interface BulletSpawnConfig extends BulletPresetConfig {
  x: number;
  y: number;
  /** The muzzle's height above the floor, px, positive up (as particles): 0 by default. */
  z?: number;
  vx: number;
  vy: number;
  ownerId?: number;
  /** The owner's entity type by default. */
  shooterEntityType?: number;
}

export interface JointDistanceOpts {
  entityA: number;
  entityB: number;
  localAnchorAX?: number;
  localAnchorAY?: number;
  localAnchorBX?: number;
  localAnchorBY?: number;
  worldAnchorX?: number;
  worldAnchorY?: number;
  length?: number;
  enableSpring?: boolean;
  hertz?: number;
  dampingRatio?: number;
  /** The joint breaks past this force (Infinity: never), and `onJointBreak` is called. */
  forceThreshold?: number;
  torqueThreshold?: number;
}

export interface JointRevoluteOpts {
  entityA: number;
  entityB: number;
  localAnchorAX?: number;
  localAnchorAY?: number;
  localAnchorBX?: number;
  localAnchorBY?: number;
  worldAnchorX?: number;
  worldAnchorY?: number;
  enableLimit?: boolean;
  lowerAngle?: number;
  upperAngle?: number;
  enableMotor?: boolean;
  motorSpeed?: number;
  maxMotorTorque?: number;
  /** The joint breaks past this force (Infinity: never), and `onJointBreak` is called. */
  forceThreshold?: number;
  torqueThreshold?: number;
}

export interface JointPrismaticOpts {
  entityA: number;
  entityB: number;
  localAnchorAX?: number;
  localAnchorAY?: number;
  localAnchorBX?: number;
  localAnchorBY?: number;
  worldAnchorX?: number;
  worldAnchorY?: number;
  /** The line B slides along, in radians and in A's own space. Neither body turns against the other. */
  axisAngle?: number;
  enableLimit?: boolean;
  /** Distances along the axis from A's anchor to B's. */
  lowerTranslation?: number;
  upperTranslation?: number;
  enableMotor?: boolean;
  motorSpeed?: number;
  maxMotorForce?: number;
  forceThreshold?: number;
  torqueThreshold?: number;
}

export interface JointWeldOpts {
  entityA: number;
  entityB: number;
  localAnchorAX?: number;
  localAnchorAY?: number;
  localAnchorBX?: number;
  localAnchorBY?: number;
  worldAnchorX?: number;
  worldAnchorY?: number;
  linearHertz?: number;
  angularHertz?: number;
  linearDampingRatio?: number;
  angularDampingRatio?: number;
  /** The joint breaks past this force (Infinity: never), and `onJointBreak` is called. */
  forceThreshold?: number;
  torqueThreshold?: number;
}

export interface JointActiveEntry {
  idx: number;
  type: number;
  entityA: number;
  entityB: number;
  localAnchorAX: number;
  localAnchorAY: number;
  localAnchorBX: number;
  localAnchorBY: number;
  length: number;
}

// --- Core ---

export declare const VERSION: string;

/** The typed array class of a component column. */
export type ComponentColumnType =
  | typeof Float32Array
  | typeof Float64Array
  | typeof Int8Array
  | typeof Int16Array
  | typeof Int32Array
  | typeof Uint8Array
  | typeof Uint16Array
  | typeof Uint32Array;

/**
 * An `ARRAY_SCHEMA` entry: the typed array class, or `{ type, length }` for a strided column (`length` values per entity);
 * `entityId: true` marks a field a save remaps through its restore id map.
 */
export type ComponentColumn = ComponentColumnType | { type: ComponentColumnType; length?: number; entityId?: boolean };

export declare class Component {
  static sharedBuffer: SharedArrayBuffer | null;
  /** Where the component's block starts in `sharedBuffer` (0 for a buffer of its own). */
  static sharedBufferByte: number;
  static globalEntityCount: number;
  static componentId: number | null;
  static ARRAY_SCHEMA: Record<string, ComponentColumn>;
  index: number;
  /** `byteOffset`: the block's start in `buffer`, a multiple of 8 (default 0). */
  static initializeArrays(buffer: SharedArrayBuffer, count: number, byteOffset?: number): void;
}

/**
 * A component instance's per-entity fields (`this.collider.radius`): one number per column of its `ARRAY_SCHEMA`, read
 * and written at the entity's index. Merged into each engine component below.
 */
export type ComponentFields<S> = { -readonly [K in keyof S]: number };

/**
 * Integer SharedResource mailbox. Bound when a field is `atomic: true` / `mailbox: true`.
 * Index last; default 0. Raw TypedArray: `view`.
 */
export declare class SharedResourceMailbox {
  view: Int32Array | Uint32Array | Int16Array | Uint16Array | Int8Array | Uint8Array | BigInt64Array | BigUint64Array;
  length: number;
  add(delta: number | bigint, index?: number): number | bigint;
  load(index?: number): number | bigint;
  store(value: number | bigint, index?: number): number | bigint;
  exchange(value: number | bigint, index?: number): number | bigint;
  compareExchange(
    expected: number | bigint,
    replacement: number | bigint,
    index?: number,
  ): number | bigint;
}

/**
 * One SAB of world data per class (not SoA × entityCount).
 * Scene.static.sharedResources binds it. Workers load the scene module; `scriptUrl` names the class's own module when
 * the scene's does not import it (optional).
 * Unmarked fields are TypedArrays (one writer). `atomic: true` / `mailbox: true` binds SharedResourceMailbox.
 */
export declare class SharedResource {
  static scriptUrl?: string | null;
  static sharedBuffer: SharedArrayBuffer | null;
  static initialize(buffer: SharedArrayBuffer, schema: Record<string, unknown>): void;
  static bindFromInit(
    entries: Array<{ className?: string; scriptUrl?: string; buffer: SharedArrayBuffer; schema: Record<string, unknown> }>,
    scope?: unknown,
  ): void;
  /**
   * In a scene played over the network, the fields that go to the other pages, by name: `{ amount: { width: 128, tolerance: 0.02 },
   * material: true }`. What create() makes of them is the same on every page and does not go. `width`: the cells of a row, of
   * one that is a grid (what changed() counts by). One way, from the host. `false` says that nothing goes.
   */
  static networkSync?: false | string[] | Record<string, true | { width?: number; tolerance?: number }>;
  /**
   * Where a field has changed since this thread last asked, whoever wrote it (this thread, another, the network): for what is
   * made from it, as a mesh or its bodies. It compares the whole field (a million cells, about a ms): once a frame, in one place.
   * @param width the cells of a row, of one that is a grid; networkSync's when it says it
   * @returns the cells that hold every change, the same object every time; the first time, all of it; null when none changed
   */
  static changed(name: string, width?: number): { x: number; y: number; width: number; height: number } | null;
}

/**
 * A game's own worker. `class WeatherWorker extends CustomWorker`, declared on the scene with
 * `static customWorkers = [[WeatherWorker, { fixedFps: 2 }]]`: the engine runs each copy in a worker of its own, off the
 * frame chain. It reads and writes what a logic worker can (components, SharedResources, Camera, Sun...); two writers
 * on one field are the game's bug to avoid.
 */
export declare class CustomWorker {
  /** The copies of this class the running scene declared (0 when it declares none), set on every thread. */
  static workerCount: number;
  /**
   * Send this custom worker anything structured-cloneable; its onMessage(data) gets a copy. The same call on the page,
   * in an entity (a logic worker) and in another custom worker. Throws when the running scene does not declare the
   * class, or for a workerIndex out of range.
   * @param workerIndex the copy (0 … workerCount - 1); left out, the copy with the fewest unfinished messages (ties
   *   round robin)
   * @returns false when nothing was sent (a thread with no way to the custom workers)
   */
  static send(data: unknown, workerIndex?: number): boolean;
  /** This copy, 0 … workerCount - 1. */
  workerIndex: number;
  /** How many copies of this class run. */
  workerCount: number;
  /** Once, before the scene starts; the scene waits for a promise it returns. */
  create(): void | Promise<void>;
  /** Each frame at its own pace (fixedFps, noLimitFPS, else the display's). A class without it runs on messages alone. */
  update?(dtRatio: number, deltaTime: number): void;
  /** What send() brought: a copy this worker may keep. */
  onMessage?(data: any): void;
}

/** A `static customWorkers` row's options. */
export interface CustomWorkerOptions {
  /** Copies of the class, each a worker of its own (1 by default). */
  count?: number;
  /** Steps a second with a constant dt (0.5: one every 2 s). */
  fixedFps?: number;
  /** As fast as it can (a frame, then a 2 ms yield). */
  noLimitFPS?: boolean;
}

export declare class GameObject {
  static startIndex: number;
  static poolSize: number;
  /** The module URL the workers load this type from when the scene's module does not import it (optional). */
  static scriptUrl?: string | null;
  /**
   * 0 = logic workers never visit this type (unless CameraInOutListener).
   * 1 = every frame. >1 = every N frames when logic.staggeredUpdates is on (tick() and tickAll alike).
   */
  static tickInterval: number;
  /**
   * In a scene played over the network the other players see this class's entities: which there are, what each one's spawn was
   * given, where they are and which way they turn go by themselves. `true`, or the fields of its components that go too:
   * `{ Health: ['hp'], Turret: { aim: { smooth: 'angle' } } }`. A class without it is each page's own (scenery, the mark of a
   * click).
   */
  static networkSync?: boolean | Record<string, string[] | Record<string, true | NetworkFieldOptions>>;
  /** The classes a network client's host thinks for (the engine's). */
  static networkPuppets: Set<typeof GameObject>;
  /** False if the type has no tick override or tickInterval is 0. */
  static typeNeedsLogicTick(EntityClass?: typeof GameObject): boolean;
  /**
   * Optional SoA batch. If defined and tick() is not overridden, the logic
   * worker calls this once with packed entity indices instead of obj.tick.
   * With tickInterval N > 1 (logic.staggeredUpdates on), each frame's list holds
   * the entities tick() would tick on that frame, each one once in N frames.
   * dtRatio is the frame's, as tick() gets it, not N frames' worth.
   * A type with FSM components and neither tick() nor tickAll has its FSMs run
   * this way, by {@link FSM.tickAll}; a tickAll of its own can call that too.
   */
  static tickAll?(list: ArrayLike<number>, count: number, dtRatio: number): void;
  /** {@link GameObject.tickOnAllScreens} for a crowd: once with the indices of its entities. Not called when there is that one. */
  static tickAllOnAllScreens?(list: ArrayLike<number>, count: number, dtRatio: number): void;
  static typeHasTickAll(EntityClass?: typeof GameObject): boolean;
  /**
   * True when the logic workers run this type's FSMs through {@link FSM.tickAll}:
   * it lists FSM components, has neither tick() nor a static tickAll, and its
   * tickInterval is not 0.
   */
  static typeRunsFsmTickAll(EntityClass?: typeof GameObject): boolean;
  /** Save this class's active entities (or an ancestor's flag). See docs/guide/SAVE_GAME.md. */
  static serializable?: boolean;
  /**
   * Neighbour aggregates the spatial workers write for this type's entities with their neighbour lists
   * ({@link NeighborAggregates}); the entities need a visualRange. See docs/guide/SPATIAL_HASHING.md.
   */
  static neighborAggregates?: NeighborAggregatesConfig;
  /** Optional per-entity filter on a serializable class: false leaves that entity out of a save. */
  static shouldSaveEntity?(entityIndex: number): boolean;
  /**
   * The scene needs RigidBody.speed when true: if any registered type sets it, Box2D writes every body's speed
   * (sqrt(vx² + vy²), 0 once asleep) with its velocities; if none does, RigidBody.speed stays 0.
   */
  static deriveSpeed: boolean;
  /**
   * Static scenery: entities of this type do not move after onSpawned. Pre-render culls their sprites through a grid, so a
   * large world of them costs what the view holds. One that spawns, despawns or is moved through the setters (x, y,
   * scale, sprite) is binned again, alone; writing its Transform columns directly is not seen. Without a Collider, a RigidBody or a LightEmitter the spatial
   * workers keep them in the grid too, and look at one again only when it changed. Default false.
   */
  static isStatic: boolean;
  /**
   * After initializeArrays: Int16 per entity. Worker index that must run this
   * entity’s logic. −1 means stride.
   * Not the LogicWorker instance (`this.logicWorker`).
   */
  static forceProcessOnLogicWorker: Int16Array | null;
  static entityTypeHasForcedLogicWorker: Uint8Array | null;
  static entityTypeForcedLogicWorkerCount: Uint16Array | null;
  /** Each entity type's active list version, bumped on every edit of the list (shared; logic workers stamp their tickInterval buckets with it). */
  static typeListVersions: Int32Array | null;
  static writeForceProcessOnLogicWorker(
    entityIndex: number,
    entityType: number,
    workerIndex: number,
  ): void;
  static entityType: number | null;
  static scene: Scene | null;
  /**
   * The realm's instances by entity index (on a class: its own, by index - startIndex). Empty until the realm's first
   * instance, which allocates the table whole (null where a slot has none yet): a scene written ECS-style allocates none.
   */
  static instances: Array<GameObject | null>;
  /** The scene's config, for code that holds an index (a static tickAll or hook): what an entity's `this.config` reads. */
  static readonly config: SceneConfig;
  index: number;
  /** The scene's config, the same object for every entity of a realm (an empty one before the scene binds it). */
  readonly config: SceneConfig;
  /** This realm's LogicWorker (its API object); null on the page and in the other workers. */
  readonly logicWorker: object | null;
  get transform(): Transform;
  get rigidBody(): RigidBody | null;
  get collider(): Collider | null;
  get spriteRenderer(): SpriteRenderer | null;
  get meshRenderer(): MeshRenderer | null;
  get adobeAnimComponent(): AdobeAnimComponent | null;
  get lpcAnimComponent(): LpcAnimComponent | null;
  get directionalSprite(): DirectionalSprite | null;
  get lightEmitter(): LightEmitter | null;
  get flashComponent(): FlashComponent | null;
  get shadowCaster(): ShadowCaster | null;
  get playerInput(): PlayerInput | null;
  get active(): number;
  set active(value: number);
  get entityType(): number;
  get x(): number;
  set x(value: number);
  get y(): number;
  set y(value: number);
  /**
   * Height above the floor, px, positive up (0: the floor). Drawn `heightScaleY` times higher, lit from its
   * height and casting from it, sorted by its floor y. Box2D never reads it: a flyer still collides in the plane unless
   * the game filters it. A child's is its parent's z plus `transform.localZ`, read-only (a write warns and is ignored).
   */
  get z(): number;
  set z(value: number);
  get rotation(): number;
  set rotation(value: number);
  /** Face along a unit direction (cos, sin) with no trig; for a body, `rotation` follows after the next physics step. */
  setRotationCS(c: number, s: number): void;
  get vx(): number;
  set vx(value: number);
  get vy(): number;
  set vy(value: number);
  get isStatic(): boolean;
  set isStatic(value: boolean);
  /**
   * A kinematic body moves by its velocity alone (setVelocity, angularVelocity, moveKinematicTo): forces,
   * gravity and contacts do not move it, and it pushes the dynamic bodies it meets (a moving platform, a door, a lift).
   * On clears isStatic; off makes the body dynamic. Spawn key `isKinematic`.
   */
  get isKinematic(): boolean;
  set isKinematic(value: boolean);
  get speed(): number;
  get alpha(): number;
  set alpha(value: number);
  get tint(): number;
  set tint(value: number);
  get visible(): boolean;
  set visible(value: boolean);
  get scaleX(): number;
  set scaleX(value: number);
  get scaleY(): number;
  set scaleY(value: number);
  get isOnScreen(): boolean;
  get anchorX(): number;
  get anchorY(): number;
  get radius(): number;
  set radius(value: number);
  get width(): number;
  set width(value: number);
  get height(): number;
  set height(value: number);
  get layerName(): string;
  get neighborCount(): number;
  getJointCount(): number;
  getJoint(i: number): number;
  getJoints(): number[];
  markDirty(): void;

  // Lifecycle hooks (override). The collision, screen, joint and direction ones need their component in static
  // components; the scene warns at load when one is missing.
  // BEGIN entity hooks: scripts/syncEntityHooks.mjs writes them from src/core/entityHooks.js (edit the table).
  // Each entity hook as a method and in its static form: the static one takes the entity's index first, runs
  // with the class as `this` and no instance, wins over the method of the same name and is inherited like one.
  /**
   * Each spawn from the pool, after its spawn config keys (it may override them). The config is the object Type.spawn
   * was given ({} when none), typed any so a subclass declares the keys it reads. Runs on the thread that sets the
   * spawn up.
   */
  onSpawned(spawnConfig: any): void;
  static onSpawned?(entityIndex: number, spawnConfig: any): void;
  /** Before the entity returns to the pool. Runs on the thread that despawns the entity. */
  onDespawned(): void;
  static onDespawned?(entityIndex: number): void;
  /** Needs CollisionListener. The first frame this entity touches another. Runs on a logic worker, before the ticks. */
  onCollisionEnter(otherIndex: number): void;
  static onCollisionEnter?(entityIndex: number, otherIndex: number): void;
  /** Needs CollisionListener. Each later frame it still touches the other. Runs on a logic worker, before the ticks. */
  onCollisionStay(otherIndex: number): void;
  static onCollisionStay?(entityIndex: number, otherIndex: number): void;
  /**
   * Needs CollisionListener. The first frame it no longer touches the other. Runs on a logic worker, before the ticks.
   */
  onCollisionExit(otherIndex: number): void;
  static onCollisionExit?(entityIndex: number, otherIndex: number): void;
  /**
   * Needs CollisionListener. A hard impact above the world's hit threshold (Collider.enableHitEvents on): the contact
   * point, the normal from this entity to the other, the approach speed. Runs on a logic worker, before the ticks.
   */
  onCollisionHit(otherIndex: number, px: number, py: number, nx: number, ny: number, approachSpeed: number): void;
  static onCollisionHit?(
    entityIndex: number,
    otherIndex: number,
    px: number,
    py: number,
    nx: number,
    ny: number,
    approachSpeed: number,
  ): void;
  /**
   * Needs JointBreakListener. A joint on this entity went past its force or torque threshold and was destroyed. Runs on
   * a logic worker, before the ticks.
   */
  onJointBreak(jointIndex: number, entityA: number, entityB: number): void;
  static onJointBreak?(entityIndex: number, jointIndex: number, entityA: number, entityB: number): void;
  /**
   * The answer to a query this entity asked with Box2d.queryAABBNextFrame, overlapCircleNextFrame,
   * castRayClosestNextFrame, castRayAllNextFrame, LiquidFun.queryAABBNextFrame or rayCastNextFrame: the request id it
   * gave, the hits found and kept, and the worker's reused hits (read them during the call). None after a despawn. Runs
   * on the logic worker that asked, before the ticks, the frame after (two when physics' step outlasts a frame).
   */
  onPhysicsQuery(requestId: number, count: number, hits: PhysicsQueryHits): void;
  static onPhysicsQuery?(entityIndex: number, requestId: number, count: number, hits: PhysicsQueryHits): void;
  /**
   * Needs CameraInOutListener. The camera's view now holds the entity. Runs on a logic worker, after its tick (after
   * the ticks for a type without tick()).
   */
  onScreenEnter(): void;
  static onScreenEnter?(entityIndex: number): void;
  /**
   * Needs CameraInOutListener. The camera's view no longer holds it. Runs on a logic worker, after its tick (after the
   * ticks for a type without tick()).
   */
  onScreenExit(): void;
  static onScreenExit?(entityIndex: number): void;
  /**
   * A BulletPool bullet hit this entity: the damage, where, the shooter (-1 when the bullet had none, or it died since
   * the shot) and its entity type. Runs on a logic worker, at the start of its frame.
   */
  onGotShot(damage: number, hitX: number, hitY: number, ownerId: number, shooterEntityType: number): void;
  static onGotShot?(
    entityIndex: number,
    damage: number,
    hitX: number,
    hitY: number,
    ownerId: number,
    shooterEntityType: number,
  ): void;
  /**
   * A message from Type.send(data, i), its own copy, or from Type.sendFast(numbers, i): the number sent, or a
   * Float64Array of the numbers that the engine reuses (valid during the call). Runs on the logic worker that runs it,
   * the frame after it was sent, before the ticks.
   */
  onMessage(data: any): void;
  static onMessage?(entityIndex: number, data: any): void;
  /**
   * One of its tweens ended its last cycle (after its delay, repeats and yoyo, on scaled time); slot is the one
   * Tween.to returned, already free. Not after Tween.cancel or a despawn; once for an xy + paint pair; never for
   * Tween.toZoom. Runs on its logic worker, before the ticks, the frame the tween ended or the next.
   */
  onTweenEnd(slot: number): void;
  static onTweenEnd?(entityIndex: number, slot: number): void;
  /**
   * A play-once animation (setAnimation(name, false)) or an Adobe clip played without loop finished, on screen or off.
   * Runs on the logic worker that ticks it, after the ticks.
   */
  onAnimationEnd(name: string): void;
  static onAnimationEnd?(entityIndex: number, name: string): void;
  /**
   * Needs LpcAnimComponent. A step of its .lpc action that names an event (the file's step events: fire, hit, land...)
   * started: every one its clock passed since the frame before, loops included, on screen or off. Runs on the logic
   * worker that ticks it, after the ticks.
   */
  onAnimationEvent(name: string): void;
  static onAnimationEvent?(entityIndex: number, name: string): void;
  /**
   * Needs DirectionalSprite or LpcAnimComponent. The direction its DirectionalSprite or LpcAnimComponent draws changed
   * (and once when it draws its first): its name (the sheet's; an .lpc character's up, left, down or right). Runs on a
   * logic worker, after the ticks.
   */
  onDirectionChanged(direction: string): void;
  static onDirectionChanged?(entityIndex: number, direction: string): void;
  // END entity hooks

  // Transform and physics
  setPosition(x: number, y: number): this;
  get angularVelocity(): number;
  set angularVelocity(value: number);
  /** 1 while the body's rotation is locked, 0 when free (0 without a RigidBody); set it with true / false or 1 / 0. */
  get fixedRotation(): number;
  set fixedRotation(value: boolean | number);
  setFixedRotation(flag: boolean | number): this;
  /** Unit vector the entity faces (rotation). */
  get forwardX(): number;
  get forwardY(): number;
  /** Unit vector to the entity's right. */
  get rightX(): number;
  get rightY(): number;
  /**
   * A kinematic body goes to (x, y), turned to `rotation` (radians; its own when omitted), over the next
   * physics step, by velocity (it pushes what is in its way), and stops there. Call it each tick to follow a path. Only
   * for a kinematic body that follows no parent.
   */
  moveKinematicTo(x: number, y: number, rotation?: number): this;
  /** Absolute velocity (px/s). */
  setVelocity(vx: number, vy: number): this;
  /** Add to velocity once (px/s), ignoring mass: a jump, a dash. */
  addVelocity(dvx: number, dvy: number): this;
  /** Multiply velocity (0.95 = 5 % slower). */
  scaleVelocity(factor: number): this;
  /** Push for this tick (px/s², ignores mass); holds until the next tick. */
  addAcceleration(x: number, y: number): this;
  /** addAcceleration of `acc` px/s² toward (x, y). */
  accelerateTowards(x: number, y: number, acc: number): this;
  /** Wake or sleep the Box2D body. */
  setAwake(awake?: boolean): this;
  /** Poll: touching `other` this frame? Needs a CollisionListener type in the scene. */
  isCollidingWith(other: number | GameObject): boolean;
  /** entity.isCollidingWith by index: entities i and other touch in the latest completed frame (logic workers). */
  static isCollidingWith(i: number, other: number): boolean;

  // Sprite and animation
  /**
   * A still: a texture ('rock1'), an animation by its atlas name ('civil1_hurt', its first frame) or a frame of one
   * ('civil1_hurt_5'), or a sheet's animation and its frame (frameIndex 0 first, -1 last: ('civil1', 'hurt', -1)). A frame
   * of a longer animation stays on that frame whatever the animation speed, until setSpritesheet or setAnimation play it
   * again; getSpritesheetName(), getAnimationName() and getAnimationFrame() give the three back.
   */
  setSprite(spriteNameOrSheet: string, animation?: string, frameIndex?: number): this;
  /** Whether it shows a sprite: setSprite or setSpritesheet gave it one. false without a SpriteRenderer. */
  hasSprite(): boolean;
  /**
   * The sheet its sprite comes from, as setSprite and setSpritesheet take it: the spritesheet, .lpc or Adobe asset that
   * declares it, however it was set (setSprite('props', 'barrel') and setSprite('props_barrel') both give 'props');
   * 'bigAtlas' for a texture of assets.textures or a built-in. null without a sprite.
   */
  getSpritesheetName(): string | null;
  /**
   * The animation it shows, in that sheet: after setSprite(sheet, animation) that animation; the one setAnimation plays
   * (with a DirectionalSprite, the direction's it draws: 'walk_left'); a texture's own name. null without a sprite, or
   * with a spritesheet and no animation yet.
   */
  getAnimationName(): string | null;
  /**
   * The frame of that animation drawn now, 0-based: the animation clock's (its start, its speed, whether it loops: a
   * play-once animation holds its last frame), the one on screen. A static sprite reads its frame (0 for a texture).
   * -1 without a sprite or an animation.
   */
  getAnimationFrame(): number;
  /**
   * Whether it shows the animation `name`, as getAnimationName() names it (with a DirectionalSprite, the direction's:
   * 'walk_left'). Cheap enough for every tick: no string is compared.
   */
  isAnimation(name: string): boolean;
  setSpritesheet(spritesheetName: string): void;
  /** Play an animation of the current spritesheet; loop false = play once (then onAnimationEnd). */
  setAnimation(animationName: string, loop?: boolean): void;
  setAnimationLoop(loop: boolean): this;
  /** Frames per 1/60 s, so fps / 60 (0.25 = 15 fps). Spawn default 0.2 (12 fps); 0 holds the frame. */
  setAnimationSpeed(speed: number): this;
  setAnimationState(state: number): this;
  setScale(x: number, y?: number): this;
  setAnchor(x: number, y: number): this;
  setVisible(value: boolean): this;

  // Layers
  setLayer(layerName: string): this;
  setLayers(names: string[]): this;
  setFeedBits(bits: number): this;
  getFeedBits(): number;
  /** The layer methods by index: entity i's sprite, Adobe and mesh rows and collider feed, as its type has them. */
  static setLayer(i: number, layerName: string): void;
  static setLayers(i: number, names: Array<string | number>): void;
  /** The first sprite layer entity i is subscribed to (entity.layerName). */
  static layerName(i: number): string;
  static setFeedBits(i: number, bits: number): void;
  static getFeedBits(i: number): number;

  // Neighbors (spatial grid; filled by the spatial workers)
  getNeighbor(i: number): number;
  /** View of this frame's neighbor indices (do not keep it). */
  getAllNeighborIds(): Uint16Array | Uint32Array;
  /** Allocates an array: prefer getNeighbor in hot code. */
  getAllNeighborInstances(): GameObject[];
  /** Fills `out` (cleared first) and returns it. */
  getAllNeighborInstancesMut(out: GameObject[]): GameObject[];

  // Attached decorations
  /** Returns the decoration pool index, or -1. Negative zIndex draws behind the entity. */
  addDecoration(
    texture: string,
    localX: number,
    localY: number,
    scaleX?: number,
    scaleY?: number,
    zIndex?: number,
    extra?: Record<string, unknown>
  ): number;
  getAttachedDecorationCount(): number;
  getAttachedDecorationIndex(slot: number): number;
  getAttachedDecoration(slot: number): Decoration | null;
  /**
   * entity.addDecoration by index: a decoration attached to entity i, its pool index or -1. No facade is made
   * (Decoration.get(id) makes one; Decoration's statics take the id).
   */
  static addDecoration(
    i: number,
    texture: string,
    localX: number,
    localY: number,
    scaleX?: number,
    scaleY?: number,
    zIndex?: number,
    extra?: Record<string, unknown>
  ): number;
  static getAttachedDecorationCount(i: number): number;
  static getAttachedDecorationIndex(i: number, slot: number): number;
  /** Mirror left-right / top-bottom (sprite or Adobe clip), independent of scale: setScale keeps it. */
  get flipX(): boolean;
  set flipX(on: boolean);
  get flipY(): boolean;
  set flipY(on: boolean);
  /** flipX, and flipY when given. */
  setFlip(x: boolean, y?: boolean): this;
  /** Scale the sprite to width × height world px; without height it keeps the aspect. */
  setDisplaySize(width: number, height?: number): this;
  /** Push for this tick (mass·px/s²); every tick while it should act. See PHYSICS.md "Moving bodies". */
  applyForce(fx: number, fy: number, atX?: number, atY?: number): this;
  /** Turn for this tick; every tick while it should act. */
  applyTorque(torque: number): this;
  /** One kick on the next physics step (mass·px/s); several add up. */
  applyImpulse(ix: number, iy: number, atX?: number, atY?: number): this;
  /** One spin kick on the next physics step. */
  applyAngularImpulse(impulse: number): this;
  setAlpha(value: number): this;
  setTint(value: number): this;
  setTileWorld(periodX: number, periodY?: number, u0?: number, v0?: number): this;
  setTileLocal(periodX: number, periodY?: number, u0?: number, v0?: number): this;
  clearTile(): this;
  bakeWorldTileToLocal(): this;
  /**
   * Enemy.spawn({ x, y }): the same call in the scene and in entities. Returns the Enemy, or null
   * when the pool is full. Live at once when this thread sets it up; on the page, or when the class
   * is pinned to another logic worker, from the next frame (until then the spawn overwrites what you
   * write to it, so pass its setup in the config).
   */
  static spawn<T extends typeof GameObject>(this: T, spawnConfig?: SpawnConfig): InstanceType<T> | null;
  /**
   * The ECS way's spawn: Enemy.spawnIndex({ x, y }) returns the entity's index, or -1 when the pool is full, and makes
   * no instance. The config's engine keys go to the columns; a static onSpawned(i, config) reads the rest. A class whose
   * onSpawned is a method gets its instance, which that method runs on.
   */
  static spawnIndex(spawnConfig?: SpawnConfig): number;
  /**
   * Enemy.despawn(enemy): despawn another entity, from the scene or an entity. Takes the entity or
   * its index (callbacks give indices). On a class, only its entities (subclasses count);
   * GameObject.despawn takes any. On the page it is sent to logic0 (true = sent). False when it is
   * not an entity of the class or, in a worker, not alive. An entity ends itself with this.despawn().
   */
  static despawn(entity: number | GameObject): boolean;
  /** The entity at a global index, on any thread (the page holds one instance per slot too). */
  static get(index: number): GameObject | undefined;
  /** Component classes the type lists (static components). */
  static components: Array<typeof Component>;
  /** Live entities of this class (call on the class: Zombie.activeCount). */
  static readonly activeCount: number;
  /** Indices of this class's live entities. */
  static getAllActive(): ArrayLike<number>;
  /** Their instances, on any thread (allocates an array). */
  static getAllActiveInstances<T extends typeof GameObject>(this: T): InstanceType<T>[];
  /** The index of one live entity of this class; null when none is live. */
  static getFirstActiveIndex(): number | null;
  static getFirstActiveInstance<T extends typeof GameObject>(this: T): InstanceType<T> | null;
  static getPoolStats(EntityClass?: typeof GameObject): { total: number; active: number; available: number; dropped: number };
  /** Despawn every live entity of the class. */
  static despawnAll(): void;
  /** Writes entity `index`'s unit axes into `out`'s frontX, frontY, rightX and rightY (reuse one object: no allocation); returns `out`. */
  static getHeadingAxes<T extends { frontX?: number; frontY?: number; rightX?: number; rightY?: number }>(index: number, out: T): T;
  /** Entity class per entity type id (main thread and logic workers). */
  static classByType: Array<typeof GameObject>;
  /** True when the entity at index (e.g. a collision callback's other) is EntityClass or a subclass of it. */
  static is(index: number, EntityClass: Function): boolean;
  /** True when the entity type at index lists ComponentClass (tags included). */
  static hasComponent(index: number, ComponentClass: Function): boolean;
  /**
   * Send entity `index` anything structured-cloneable; its onMessage(data) runs on the logic worker that
   * runs it, in its next frame, before its tick, with its own copy. The receiver's class is the address:
   * `MySoldier.send(data, i)`, or `GameObject.send(data, other)` when the class is not known. A clone on both sides:
   * for data sent now and then (numbers sent often: sendFast; data every frame: a SharedResource). To an entity spawned
   * and not set up yet (a spawn from the page) it waits until the entity is active; dropped if it despawns first. In
   * debug mode an index that is not one of this class (or a subclass) throws.
   * @returns false when nothing was sent (no type defines onMessage, or index is neither a live entity nor one being
   *   spawned)
   */
  static send(data: unknown, index: number): boolean;
  /**
   * Send entity `index` numbers through its logic worker's inbox ring, nothing made on either side: a
   * number (it arrives as that number), a numeric typed array or an array of numbers, up to 256 (they arrive as a
   * Float64Array of their count, reused by the engine: valid during onMessage). Strings and objects throw (use send).
   * To an entity spawned and not set up yet it waits until the entity is active; dropped if it despawns first.
   * @returns false when not sent (no type defines onMessage, or the inbox is full: it warns once and drops)
   */
  static sendFast(numbers: number | ArrayLike<number>, index: number): boolean;
  /** Is this entity an EntityClass or a subclass? Another entity: GameObject.is(index, EntityClass). */
  is(EntityClass: Function): boolean;
  /** Does this entity's type list ComponentClass? Another entity: GameObject.hasComponent(index, ComponentClass). */
  hasComponent(ComponentClass: Function): boolean;
  /** End this entity (on the page: logic0 does it). Another one: Enemy.despawn(other). */
  despawn(): void;
  /**
   * Override it: this entity's logic each frame.
   * @param dtRatio the frame's time over a 60 fps frame (1 = 16.67 ms): `this.x += speed * dtRatio`
   * @param deltaTime the frame's time, ms
   * @param accumulatedTime the time since the logic worker started, ms
   * @param frameNumber the logic worker's frame, from 1
   */
  tick(dtRatio?: number, deltaTime?: number, accumulatedTime?: number, frameNumber?: number): void;
  /**
   * What is only seen or heard: a flame's flicker, smoke, the noise of a shot. After every entity's tick(), every frame (whatever the
   * tickInterval). In a scene played over the network it runs on every player's page, the host's too, while tick(), which decides
   * what happens, runs on the host's alone. It does not move the entity: where it is comes from the host.
   */
  tickOnAllScreens?(dtRatio?: number, deltaTime?: number, accumulatedTime?: number, frameNumber?: number): void;
}

export declare class GameEngine {
  static states: Readonly<{ TRANSITIONING: 0; READY: 1 }>;
  autoResize: boolean;
  preventContextMenu: boolean;
  preventDefaultKeys: boolean;
  injectStyles: boolean;
  presentWhenHidden: boolean;
  /** Whether a scene change keeps the engine workers (GameEngineConfig.keepWorkers). */
  keepWorkers: boolean;
  /** The element the canvas fills (config.container); null when it covers the window. */
  container: HTMLElement | null;
  canvasWidth: number;
  canvasHeight: number;
  canvas: HTMLCanvasElement | null;
  currentScene: Scene | null;
  state: number;
  transitionCooldown: number;
  debugEnabled: boolean;
  /** The debug overlay, once it is in (it loads with the first loadScene); null before that and with debug off. */
  debugUI: DebugUI | null;
  /** What registerScenes was given. */
  registeredScenes: DebugSceneEntry[];
  constructor(config?: GameEngineConfig);
  /** The scenes the debug overlay's Scene tab offers, one button each; any time, before or after the overlay loads. */
  registerScenes(scenes: DebugSceneEntry[]): void;
  /**
   * data: handed to the scene as scene.data and as the argument of preload / create / createNewGame. params: what
   * WEED.params reads on every thread, in place of the page's query. Resolves once the scene runs (false: another load was
   * under way); rejects when the scene or one of its workers fails before that.
   */
  loadScene(source: string | typeof Scene, options?: { data?: unknown; params?: string | URLSearchParams | Record<string, string>; onProgress?: (done: number, total: number, stage: string) => void; restorePayload?: object; restoreSlot?: string; export?: string; scriptUrl?: string }): Promise<boolean>;
  readonly presenting: boolean;
  setPresenting(on: boolean): void;
  rebindSurface(): void;
  pause(): void;
  resume(): void;
  getPoolStats(EntityClass: string | typeof GameObject): {
    total: number;
    active: number;
    available: number;
    /** Spawns that found the pool empty this scene (one warning, then counted). */
    dropped: number;
  };
  /** Scene debug flags buffer (same as {@link Scene.debugFlags}). */
  get debug(): DebugFlags | undefined;
  get debugFlags(): DebugFlags | undefined;
  /** Engine forwards to `Mouse` static API; `undefined` when no scene. */
  get mouse(): typeof Mouse | undefined;
  /** World-space snapshot `{ zoom, x, y }` from the active scene (not the {@link Camera} class). */
  get camera(): SceneCameraView | undefined;
  get config(): SceneConfig | undefined;
  get rng(): (() => number) | undefined;
  get workers(): SceneWorkers | undefined;
  get numberOfLogicWorkers(): number | undefined;
  readonly isReady: boolean;
  readonly isTransitioning: boolean;
  readonly isFullscreen: boolean;
  resize(width: number, height: number): void;
  requestFullscreen(): Promise<void>;
  exitFullscreen(): void;
  destroy(): Promise<void>;
}

export interface QueryEntityMetadataEntry {
  entityType: number;
  className: string;
  entityClass: typeof GameObject;
  components: (typeof Component)[];
  componentMask: bigint;
  startIndex: number;
  endIndex: number;
  poolSize: number;
}

export interface QueryPrecomputedDefinition {
  name: string;
  componentClasses: (typeof Component)[];
  queryMask: bigint;
  typeMask: bigint;
  resultOffset: number;
}

/** The type of `scene.querySystem`: the package exports no such class, so it is no value to import. */
export interface QuerySystem {
  entityMetadata: QueryEntityMetadataEntry[];
  queryToTypeMask: Map<bigint, bigint>;
  precomputedQueries: QueryPrecomputedDefinition[];
  queryMaskToIndex: Map<bigint, number>;
  queryResultsSAB: SharedArrayBuffer | null;
  queryVersionSAB: SharedArrayBuffer | null;
  queryMaskCache: Map<string, bigint>;
  queryMaskByClasses: WeakMap<object, bigint>;
  entityMetadataView: Uint16Array | null;
  queryCacheView: DataView | Uint8Array | null;
  queryVersionData: Int32Array | null;
  queryResultViews: unknown[];
  _fallbackActiveQueryCache: Map<bigint, unknown>;
  _queryResultBuffer: Uint16Array | null;
  buildQueries(registeredClasses: SceneRegisteredClassEntry[]): void;
  definePrecomputedQueries(
    componentClasses: QuerySystemPrecomputeComponentMap,
    sceneQueries?: ReadonlyArray<SceneQueryTuple>
  ): void;
  createSharedBuffers(): QuerySystemSharedBuffersResult;
  query(componentClasses: ReadonlyArray<typeof Component>): Uint16Array | Uint32Array;
  queryActiveEntities(componentClasses: ReadonlyArray<typeof Component>): Uint16Array | Uint32Array;
  queryActiveEntitiesSlow(componentClasses: ReadonlyArray<typeof Component>): Uint16Array | Uint32Array;
  publishPrecomputedActiveQueries(frameNumber?: number): void;
  serialize(): Record<string, unknown>;
  getPrecomputedQueryCount(): number;
}

export declare class Query {
  static reset(): unknown;
  static ensureSystem(): QuerySystem;
  static bindSystem(system: QuerySystem): void;
  static buildQueries(registeredClasses: SceneRegisteredClassEntry[]): void;
  static definePrecomputedQueries(
    componentClasses: QuerySystemPrecomputeComponentMap,
    sceneQueries?: ReadonlyArray<SceneQueryTuple>
  ): void;
  static createSharedBuffers(): QuerySystemSharedBuffersResult;
  static serialize(): Record<string, unknown>;
  static readonly queryResultViews: unknown[] | undefined;
  static readonly queryEntityCapacity: number;
  static getPrecomputedQueryCount(): number;
  /** Entity indices, Uint32Array with 32-bit entity ids (shared: do not modify). */
  static query(componentClasses: ReadonlyArray<typeof Component>): Uint16Array | Uint32Array;
  static queryActiveEntities(componentClasses: ReadonlyArray<typeof Component>): Uint16Array | Uint32Array;
  /** Logic frame that last published this precomputed active query. -1 if unknown. */
  static queryPublishedFrame(componentClasses: ReadonlyArray<typeof Component>): number;
  static queryActiveEntitiesSlow(componentClasses: ReadonlyArray<typeof Component>): Uint16Array | Uint32Array;
}

/** Box2D's collision filter for a query: only fixtures whose category passes `maskBits` and whose mask holds `categoryBits` (defaults 1 and 0xFFFFFFFF; a 0 in either finds nothing, as Ray's mask 0). */
export interface Box2dFilter {
  categoryBits?: number;
  maskBits?: number;
}

/** What `Box2d.castRayClosest` fills: `hit` is false on a miss (then `entityIndex` is -1); `fraction` is along the displacement. */
export interface Box2dRayHit {
  hit: boolean;
  entityIndex: number;
  fraction: number;
  hitX: number;
  hitY: number;
}

/**
 * The hits `onPhysicsQuery(requestId, count, hits)` gets: its logic worker's own, reused by every answer
 * (read them during the call). The first `count` of each array hold the answer.
 */
export interface PhysicsQueryHits {
  /** The entity of each hit (Box2D's queries); the particle's index (LiquidFun's). */
  readonly index: Int32Array;
  /** Rays only: where along the ray (0 at its origin, 1 at its end). */
  readonly fraction: Float32Array;
  /** Rays only: the hit point, px. */
  readonly x: Float32Array;
  /** Rays only: the hit point, px. */
  readonly y: Float32Array;
}

/** One shape a `Box2d.castRayAll` ray crossed. */
export interface Box2dRayAllHit {
  entityIndex: number;
  fraction: number;
  hitX: number;
  hitY: number;
}

export declare class Box2d {
  static collectDetailedStats: boolean;
  /** True when `config.physics.enabled === false` — query/explode throw. */
  static physicsWorkerAbsent: boolean;
  static beginFrame(): void;
  static consumeStats(): { ms: number; count: number };
  /**
   * Sync (logic workers): fills `out` with the entities found, each once, and returns how many (may exceed `out.length`).
   * Physics steps while logic runs: a call that lands mid-step waits for the step to end, up to about one physics step a
   * frame. With many queries a frame or a heavy physics step, use {@link Box2d.queryAABBAsync}. On one worker, a sync call made while that
   * worker's own async call of the same query is unanswered throws (only that worker could free the slot).
   */
  static queryAABB(x0: number, y0: number, x1: number, y1: number, out: Int32Array, filter?: Box2dFilter): number;
  /** No wait (main thread and logic workers): resolves with the count, `out` filled, when physics answers. */
  static queryAABBAsync(x0: number, y0: number, x1: number, y1: number, out: Int32Array, filter?: Box2dFilter): Promise<number>;
  /** Sync (logic workers): as {@link Box2d.queryAABB}, for a circle, and waits as it does; no wait: {@link Box2d.overlapCircleAsync}. */
  static overlapCircle(cx: number, cy: number, radius: number, out: Int32Array, filter?: Box2dFilter): number;
  /** No wait (main thread and logic workers): resolves with the count, `out` filled, when physics answers. */
  static overlapCircleAsync(cx: number, cy: number, radius: number, out: Int32Array, filter?: Box2dFilter): Promise<number>;
  /**
   * Sync (logic workers): `dx, dy` is a displacement, not a point. Returns `out` (or a new object). Waits for a physics
   * step as {@link Box2d.queryAABB} does; no wait: {@link Box2d.castRayClosestAsync}.
   */
  static castRayClosest(ox: number, oy: number, dx: number, dy: number, out?: Box2dRayHit | null, filter?: Box2dFilter): Box2dRayHit;
  /** No wait (main thread and logic workers): resolves with `out`, filled, when physics answers. Same query as `castRayClosest` and the batch. */
  static castRayClosestAsync(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    out?: Box2dRayHit | null,
    filter?: Box2dFilter,
  ): Promise<Box2dRayHit>;
  /**
   * Sync (logic workers): `count` rays (at most 4096) in one round trip: `rays` is interleaved ox, oy, dx, dy; `entities[i]`
   * gets the hit id or -1. Returns how many were cast. One wait for them all, as {@link Box2d.queryAABB}'s.
   */
  static castRayClosestBatch(count: number, rays: ArrayLike<number>, entities: Int32Array, filter?: Box2dFilter): number;
  /**
   * Sync (logic workers): fills `out` (or a new array) with one entry per shape crossed; entries already in `out` are
   * reused. Waits for a physics step as {@link Box2d.queryAABB} does; no wait: {@link Box2d.castRayAllAsync}.
   */
  static castRayAll(ox: number, oy: number, dx: number, dy: number, out?: Box2dRayAllHit[] | null, filter?: Box2dFilter): Box2dRayAllHit[];
  /** No wait (main thread and logic workers): resolves with `out`, filled, when physics answers. */
  static castRayAllAsync(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    out?: Box2dRayAllHit[] | null,
    filter?: Box2dFilter,
  ): Promise<Box2dRayAllHit[]>;
  /**
   * No wait, nothing allocated (logic workers): the entities in the box come to entity `entityIndex`'s
   * `onPhysicsQuery(requestId, count, hits)` in `hits.index`, on this logic worker before the ticks, the frame after (two
   * when physics' step outlasts a frame). `requestId`: the game's own int32, handed back as given. Throws when the
   * entity's class has no `onPhysicsQuery`, and on the main thread (use {@link Box2d.queryAABBAsync}). False when it
   * could not be queued this frame (`physics.queryRingCapacity`, or physics two frames behind).
   */
  static queryAABBNextFrame(
    entityIndex: number,
    requestId: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    filter?: Box2dFilter,
  ): boolean;
  /** As {@link Box2d.queryAABBNextFrame}, for a circle. */
  static overlapCircleNextFrame(
    entityIndex: number,
    requestId: number,
    cx: number,
    cy: number,
    radius: number,
    filter?: Box2dFilter,
  ): boolean;
  /**
   * As {@link Box2d.queryAABBNextFrame}, for the closest shape along a ray (`dx, dy` a displacement): `count` 0 or 1;
   * the hit's entity in `hits.index[0]`, its `fraction`, `x` and `y`.
   */
  static castRayClosestNextFrame(
    entityIndex: number,
    requestId: number,
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    filter?: Box2dFilter,
  ): boolean;
  /** As {@link Box2d.castRayClosestNextFrame}, every shape the ray crosses (in the order Box2D finds them). */
  static castRayAllNextFrame(
    entityIndex: number,
    requestId: number,
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    filter?: Box2dFilter,
  ): boolean;
  static explode(
    optsOrX:
      | {
          x: number;
          y: number;
          radius: number;
          impulsePerLength: number;
          maskBits?: number;
        }
      | number,
    y?: number,
    radius?: number,
    impulsePerLength?: number,
    maskBits?: number,
  ): void;
  static getMovedBodies(): {
    list: Uint32Array;
    count: number;
    bits: Uint8Array | null;
    generation: number;
    fellAsleep: Uint8Array | null;
  };
}

export declare class Decal {
  /**
   * A floor stamp: the emit's look (`texture`, or `spritesheet` / `animation` / `frame`; `x`, `y`, `scale` / `scaleX` /
   * `scaleY`, `tint`, `alpha`, `blendMode`, `count`) and `rotation`, radians about its centre (clockwise on screen, as a
   * sprite's; a number or a `{ min, max }` drawn per stamp; upright when left out). `rotC` and `rotS`, both given, win
   * over `rotation`, as emit's: the turn's cosine and sine as they are (e.g. an entity's `forwardX` / `forwardY`), no trig.
   * Drawn into the floor by the renderer's next frame, from any thread, the misc worker's too. Returns the stamps
   * queued (0 with decals off or the queue full).
   */
  static stamp(config: Record<string, unknown>): number;
}

/** The GPU a scene draws on ({@link Scene.gpu}). */
export interface SceneGpu {
  readonly backend: 'webgl' | 'webgpu';
  readonly name: string;
  /** The maker in WebGPU's spelling: 'intel', 'amd', 'nvidia', 'apple', 'arm', 'qualcomm', … or ''. */
  readonly vendor: string;
  readonly kind: 'discrete' | 'integrated' | 'tiled' | 'software' | 'unknown';
}

export declare class Scene {
  static WORKER_INDICES: Readonly<Record<string, number>>;
  /**
   * A scene class's own `static config` is its declaration. `Scene.config` itself, the base class's, is the running
   * scene's config, resolved over the engine's defaults, the same on every thread (the page, an entity on a logic worker,
   * a custom worker; null when none runs there); on the page a scene's `this.config` is the same once it runs. Live keys
   * (`lighting.updateInterval`, `lighting.sun`'s but startHour and colors, `lighting.sun.dayCycle`'s,
   * `renderer.atlasMipmapFilter`, `renderer.renderScale`, `renderer.autoQuality`, `renderer.autoQualityMinFps`) read their value now and take a write from the next frame on every worker:
   * `Scene.config.lighting.updateInterval = 2`. Any other key
   * applies when the scene loads: a write to it while the scene runs throws a TypeError naming it.
   */
  static config: SceneConfig;
  static assets: SceneAssetsManifest;
  static audios: SoundManifest;
  /**
   * Entity pools: `[Class, count]` pairs. Plain arrays are accepted too, since JavaScript infers `[[Player, 2]]` as
   * `(number | typeof Player)[][]` rather than tuples (TypeScript users can write `as const`).
   */
  static entities: ReadonlyArray<SceneEntityDefinitionTuple | ReadonlyArray<typeof GameObject | number>>;
  /**
   * `[[GameState, { score: { type: Int32Array, mailbox: true } }]]`: each class with its schema. Plain arrays are accepted
   * too, as for `entities`.
   */
  static sharedResources: ReadonlyArray<
    [typeof SharedResource, Record<string, unknown>] | ReadonlyArray<typeof SharedResource | Record<string, unknown>>
  >;
  /**
   * The game's own workers, `[Class]` or `[Class, { count, fixedFps, noLimitFPS }]` rows, at most 8
   * copies in all.
   */
  static customWorkers: ReadonlyArray<readonly [typeof CustomWorker] | readonly [typeof CustomWorker, CustomWorkerOptions]>;
  static queries: SceneQueryTuple[];
  /** Optional scene module href. `loadScene(url)` sets this when missing. */
  static scriptUrl?: string | null;
  game: GameEngine;
  loadedTextures: unknown;
  /**
   * The absolute URL of the scene module the workers import(): loadScene's URL, its `scriptUrl` option, the scene
   * class's `static scriptUrl`, or the one the engine finds; null when there is none (the workers then load each entity
   * type from its `static scriptUrl`).
   */
  sceneScriptUrl: string | null;
  /** The scene's resolved config; once the scene runs, the same live view as {@link Scene.config}. */
  config: SceneConfig;
  imageUrls: SceneAssetsManifest;
  /** The scene's own files (static assets.files) by name, as each entry reads it; filled before preload(). */
  files: Record<string, ArrayBuffer | string | unknown>;
  audioUrls: string[];
  loadedAudioNames: string[];
  seed: number;
  rng: () => number;
  state: SceneBuiltinState;
  keyboard: Record<string, boolean>;
  camera: SceneCameraView;
  workers: SceneWorkers;
  querySystem: QuerySystem;
  pendingPhysicsUpdates: unknown[];
  /** Proxied view of `config.physics`; writes forward to workers via {@link Scene.updatePhysicsConfig}. */
  physics: Record<string, unknown>;
  workerReadyStates: Record<string, boolean>;
  /**
   * The GPU the browser gave the page, set before `preload()` and `create()` run (null until then). `name` is the
   * browser's name for it (WebGL's renderer string, or the WebGPU adapter's vendor and architecture), `vendor` its
   * maker; `kind` is read from that name: 'integrated' (shares the CPU's memory: Intel HD/UHD/Iris, AMD APUs),
   * 'discrete', 'tiled' (Apple, mobile), 'software' (drawn by the CPU) or 'unknown'. On an integrated GPU the engine
   * also warns once in the console; what to tell players is the game's choice.
   */
  readonly gpu: SceneGpu | null;
  numberOfSpatialWorkers: number;
  totalWorkers: number;
  buffers: SceneBuffers;
  nextComponentId: number;
  componentPools: Record<
    string,
    {
      ComponentClass: typeof Component;
    }
  >;
  registeredClasses: SceneRegisteredClassEntry[];
  totalEntityCount: number;
  debugFlags: DebugFlags | null;
  get numberOfLogicWorkers(): number;
  get hasParticles(): boolean;
  get maxParticlesPerThread(): number;
  get hasDecorations(): boolean;
  get maxDecorations(): number;
  get hasBullets(): boolean;
  get maxBullets(): number;
  get needsMiscWorker(): boolean;
  get shadowsEnabled(): boolean;
  get maxShadowCastingLights(): number;
  get maxShadowsPerLight(): number;
  get maxShadowsPerEntity(): number;
  get maxShadowSprites(): number;
  get decalsEnabled(): boolean;
  get decalsTileSize(): number;
  get decalsResolution(): number;
  get decalsTilePixelSize(): number;
  get maxFlashes(): number;
  get navigationEnabled(): boolean;
  constructor(game: GameEngine);
  init(): Promise<void>;
  exposeGlobalReferences(): void;
  /** What game.loadScene(url, { data }) passed; null when nothing. Main thread only. */
  data: unknown;
  preload(data?: unknown): void | Promise<void>;
  create(data?: unknown): void | Promise<void>;
  /** New game only (skipped when a save is loaded). */
  createNewGame(data?: unknown): void | Promise<void>;
  /**
   * After a save is applied; payload.custom is what onSaveGame returned (null if nothing).
   * payload.allEntitiesRestored is true after a hot reload or a restart after a GPU loss
   * (payload.restartReason says which): every entity is back already (serializable or not), so
   * do not spawn entities here again.
   */
  onLoadGame(payload: {
    custom: unknown;
    allEntitiesRestored?: boolean;
    restartReason?: 'hotReload' | 'gpuLost';
    /** The saved entities, one table per type (already restored when this runs). */
    entities?: SavedEntityTable[];
    [key: string]: unknown;
  }): void | Promise<void>;
  /** While a save is built: scene state outside entities (score, flags, level), as JSON data. */
  onSaveGame(): unknown;
  /**
   * Send the running scene anything structured-cloneable, from any thread (an entity's code, a worker, the
   * page): its onMessage(data) runs on the main thread with its own copy, as the message arrives (a send on the page
   * arrives in a microtask). `MyScene.send(data)`, or `Scene.send(data)` without importing the scene. In debug
   * mode a scene class the running scene is not (nor extends) throws.
   * @returns false when nothing was sent (no scene runs on the page)
   */
  static send(data: unknown): boolean;
  /** A message from Scene.send, on the main thread, with its own copy of data. Override it. */
  onMessage(data: any): void;
  /** Steps onLoadProgress reports, in boot order. */
  static readonly LOAD_STEPS: readonly string[];
  /** Once per finished boot step (main thread): drive an HTML loading screen. Last call: 'world'. */
  onLoadProgress(done: number, total: number, stage: string): void;
  update(dtRatio: number, deltaTime: number, accumulatedTime: number, frameNumber: number): void;
  createSharedBuffers(): void;
  preInitializeEntityTypeArrays(): void;
  /** The scene's atlas described by name, made when asked; null before it loads. */
  readonly bigAtlasJson: BigAtlasJson | null;
  preloadAssets(
    imageUrls: Record<string, string>,
    spritesheetConfigs?: Record<string, unknown>
  ): Promise<void>;
  preloadAudios(audioManifest: unknown): Promise<void>;
  buildTextureMetadata(): void;
  setupWorkerCommunication(): Promise<unknown>;
  createWorkers(): Promise<void>;
  handleMessageFromWorker(e: MessageEvent): void;
  handleWorkerReady(workerName: string): void;
  getAllWorkers(): Worker[];
  startAllWorkers(): void;
  stepFrame(deltaTimeMs?: number): Promise<void>;
  stepFrames(count: number, deltaTimeMs?: number): Promise<void>;
  hashActiveTransforms(): { hash: string; count: number };
  hashLiquidFun(): { hash: string; count: number };
  countActiveTransforms(): number;
  readWorkerStepMs(): {
    physics: number;
    misc: number;
    renderer: number;
    preRender: number;
    /** 0 in a scene without the lighting worker. */
    lighting: number;
    spatial: number;
    logic: number;
    main: number;
  };
  updatePhysicsConfig(partialConfig?: Record<string, unknown>): void;
  onKeyDown(key: string): void;
  onKeyUp(key: string): void;
  updateKeyboardBuffer(): void;
  updateCameraBuffer(): void;
  startMainLoop(): void;
  updateInternal(deltaTime: number): void;
  updateSunDayCycle(deltaTime: number): void;
  createKeyIndexMap(): Record<string, number>;
  destroy(): Promise<void>;
  pause(): void;
  resume(): void;
  setPresenting(on: boolean): void;
  rebindSurface(): void;
  resize(width: number, height: number): void;
  getPoolStats(EntityClass: string | typeof GameObject): {
    total: number;
    active: number;
    available: number;
    /** Spawns that found the pool empty this scene (one warning, then counted). */
    dropped: number;
  };
  registerEntityClass(
    EntityClass: typeof GameObject,
    count: number,
    scriptPath?: string | null
  ): void;
  loadEntityScriptsInMainThread(): Promise<void>;
  getMemoryUsageSummary(): MemoryUsageSummary;
  getMemoryUsageReport(): SceneMemoryUsageReport;
  /** Save to IndexedDB (auto slot id when omitted). Pauses for a consistent snapshot. */
  saveGame(slotId?: string): Promise<unknown>;
  /** Remount this scene from a slot (keeps this.data). */
  loadGame(slotId: string): Promise<unknown>;
  /** Pause every worker and wait until they all stopped (saves use it). */
  pauseAndSettle(timeoutMs?: number): Promise<void>;
  get numberOfPreRenderWorkers(): number;
  /**
   * Game-code errors this scene, from the workers and from the scene's own update(), one row per distinct
   * (class, phase, message). The first one is in the console; repeats are counted here.
   */
  getEntityErrors(): Array<{
    phase: string;
    className: string;
    entityIndex: number;
    message: string;
    stack: string;
    count: number;
  }>;
  getSharedBufferSize(includeBreakdown?: false): number;
  getSharedBufferSize(includeBreakdown: true): SharedBufferSizeBreakdown;
  getSharedBufferSize(includeBreakdown?: boolean): number | SharedBufferSizeBreakdown;
}

export declare class FSM extends Component {
  static readonly isFSM: true;
  static readonly ARRAY_SCHEMA: {
    state: typeof Uint8Array;
    time: typeof Float32Array;
    nextState: typeof Int16Array;
  };
  static states: Record<string, typeof FSMState>;
  static initial: typeof FSMState | null;
  static state: Uint8Array;
  static time: Float32Array;
  static nextState: Int16Array;

  /** This entity's FSM, from its tick(): `this.walkFSM.tick(dtRatio)`. */
  tick(dt: number): void;
  changeState(StateClass: typeof FSMState): void;
  forceChangeState(StateClass: typeof FSMState): void;

  /**
   * Tick the FSMs of `count` listed entities of EntityClass, as each one's tick(dt) would: the
   * pending transition (onExit, onEnter), the time in state, the state's onUpdate, entity by
   * entity in the list's order. On FSM itself, every FSM component of EntityClass (components
   * order) for each entity before the next; on an FSM subclass, that FSM alone. It makes no
   * instance: states get the index. The logic workers call it for a type with FSM components and
   * neither tick() nor tickAll; a type's own static tickAll can call it:
   * `FSM.tickAll(list, count, dtRatio, this)`.
   */
  static tickAll(list: ArrayLike<number>, count: number, dt: number, EntityClass: typeof GameObject): void;

  static initializeArrays(buffer: SharedArrayBuffer, count: number, byteOffset?: number): void;
  static changeState(i: number, StateClass: typeof FSMState): void;
  static getStateName(i: number): string | null;
  static isInState(i: number, StateClass: typeof FSMState): boolean;
  static forceChangeState(i: number, StateClass: typeof FSMState): void;
  static initializeEntity(i: number): void;
}

/**
 * Pure static state node for {@link FSM}. Subclass per state; the engine sets {@link FSMState.fsm}
 * and {@link FSMState.stateIndex} when linking the graph.
 */
export declare class FSMState {
  static fsm: typeof FSM | null;
  /** Assigned when the FSM links states at init. */
  static stateIndex: number;
  /** `i`: the entity's index (the instance, when a state wants it: `GameObject.get(i)`). */
  static onEnter(i: number, fromState: string | null): void;
  static onExit(i: number, toState: string): void;
  /** `timeInState`: time in this state, in whole milliseconds. */
  static onUpdate(i: number, dt: number, timeInState?: number): void;
}

export declare const DEBUG_FLAGS: Readonly<DebugFlagConstants>;

export declare class DebugFlags {
  flags: Uint8Array;
  colors: DebugFlagsPalette;
  constructor(debugBuffer: SharedArrayBuffer);
  /** Turn one flag (DEBUG_FLAGS) on or off; SHOW_WORLD_3D takes what showWorld3d takes. */
  setFlag(flag: number, enabled?: boolean | number | DebugWorld3dLayer | DebugWorld3dLayer[]): this;
  showColliders(enabled?: boolean): this;
  showVelocity(enabled?: boolean): this;
  showAcceleration(enabled?: boolean): this;
  showNeighbors(enabled?: boolean): this;
  showSpatialGrid(enabled?: boolean): this;
  showEntityInfo(enabled?: boolean): this;
  showLights(enabled?: boolean): this;
  showFPSGraph(enabled?: boolean): this;
  showProfiler(enabled?: boolean): this;
  showEntityIndices(enabled?: boolean): this;
  showActiveOnly(enabled?: boolean): this;
  showDebugDraws(enabled?: boolean): this;
  showSelectedEntity(enabled?: boolean): this;
  showSleepingEntities(enabled?: boolean): this;
  showSleepingCells(enabled?: boolean): this;
  showCollisionCandidates(enabled?: boolean): this;
  showJoints(enabled?: boolean): this;
  showEntityOrigins(enabled?: boolean): this;
  showMeshes(enabled?: boolean): this;
  /** The 3D world's layers drawn over the game: true every layer, false none, a mask, a layer's name or a list of names. */
  showWorld3d(layers?: boolean | number | DebugWorld3dLayer | DebugWorld3dLayer[]): this;
  /** The 3D world's layers on now, as bits (volumes 1, cards 2, solids 4, lights 8, lathes 16, heights 32; 0 none). */
  getWorld3dLayers(): number;
  setSelectedEntity(entityIndex: number): this;
  getSelectedEntity(): number;
  clearSelectedEntity(): this;
  enable(options?: DebugFlagsEnableOptions): this;
  disableAll(): this;
  enablePhysicsDebug(): this;
  enableAIDebug(): this;
  enablePerformanceDebug(): this;
  isEnabled(flag: number): boolean;
  getState(): DebugFlagsStateSnapshot;
}

/** A debug overlay scene switcher entry: a module URL (workers import it), a class, or a loader. */
export interface DebugSceneEntry {
  name: string;
  url?: string;
  export?: string;
  class?: typeof Scene;
  load?: () => Promise<typeof Scene> | typeof Scene;
}

export declare class DebugUI {
  scene: Scene | null;
  debugFlags: DebugFlags | null;
  gameEngine: GameEngine | null;
  updateInterval: number;
  openSection: string | null;
  sections: Record<string, { tab: HTMLElement; panel?: HTMLElement }>;
  registeredScenes: DebugSceneEntry[];
  container: HTMLDivElement | null;
  stats: unknown;
  canvas: unknown;
  tools: unknown;
  panels: Record<string, unknown>;
  constructor(options?: DebugUIOptions);
  /** GameEngine.registerScenes hands its list here when the overlay is in. */
  registerScenes(scenes: DebugSceneEntry[]): void;
  attach(gameEngine: GameEngine, scene: Scene): void;
  detach(): void;
  start(): void;
  stop(): void;
  toggle(): void;
  show(): void;
  hide(): void;
  destroy(): void;
  static drawLine: typeof DebugDraw.drawLine;
  static drawCircle: typeof DebugDraw.drawCircle;
  static drawRect: typeof DebugDraw.drawRect;
  static drawText: typeof DebugDraw.drawText;
  static drawPoint: typeof DebugDraw.drawPoint;
  static highlightCell: typeof DebugDraw.highlightCell;
}

export declare class DebugDraw {
  static readonly TYPE_LINE: number;
  static readonly TYPE_CIRCLE: number;
  static readonly TYPE_RECT: number;
  static readonly TYPE_TEXT: number;
  static readonly TYPE_CELL: number;
  static readonly TYPE_POINT: number;
  static readonly ENTRY_STRIDE: number;

  static getBufferSize(maxEntries?: number): number;
  static initialize(sab: SharedArrayBuffer, maxEntries?: number): void;

  static drawLine(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    color?: number,
    duration?: number
  ): void;
  static drawCircle(x: number, y: number, radius: number, color?: number, duration?: number): void;
  static drawRect(
    x: number,
    y: number,
    w: number,
    h: number,
    color?: number,
    duration?: number
  ): void;
  static drawPoint(x: number, y: number, color?: number, duration?: number): void;
  static highlightCell(cellX: number, cellY: number, color?: number, duration?: number): void;
  static drawText(x: number, y: number, text: string, color?: number, duration?: number): void;
}

export declare class Mouse {
  static readonly MAX: 4;
  static readonly BUFFER_SIZE: number;
  static isDebugToolActive: boolean;

  static initialize(buffer: SharedArrayBuffer | Float32Array): void;
  static get isInitialized(): boolean;
  static reset(): void;

  static get x(): number;
  static set x(value: number);
  static get y(): number;
  static set y(value: number);
  static get prevX(): number;
  static get prevY(): number;
  static xAt(i: number): number;
  static yAt(i: number): number;
  /** Canvas pixels of contact slot i (readable on every realm). */
  static canvasXAt(i: number): number;
  static canvasYAt(i: number): number;
  static prevXAt(i: number): number;
  static prevYAt(i: number): number;

  static get isButton0Down(): boolean;
  static set isButton0Down(value: boolean);
  static get isButton1Down(): boolean;
  static set isButton1Down(value: boolean);
  static get isButton2Down(): boolean;
  static set isButton2Down(value: boolean);
  static isDownAt(i: number): boolean;
  static get count(): number;

  static get isButton0Pressed(): boolean;
  static get isButton0Released(): boolean;
  static get isButton1Pressed(): boolean;
  static get isButton1Released(): boolean;
  static get isButton2Pressed(): boolean;
  static get isButton2Released(): boolean;
  static isPressedAt(i: number): boolean;
  static isReleasedAt(i: number): boolean;

  static get isPresent(): boolean;
  static set isPresent(value: boolean);
  /** What the wheel turned for this frame (deltaY, down is positive). A worker gets it at the end of the page's frame. */
  static get wheel(): number;
  static set wheel(value: number);
  static get prevWheel(): number;
  static addWheel(deltaY: number): void;

  static pinchRatio(): number;
  static get pinchX(): number;
  static get pinchY(): number;

  static updateEdgeFlags(): void;
  static snapshotPreviousFrame(): void;
  static updateWorldPosition(camera: Vec2Mutable & { zoom: number }): void;

  static pointerDown(e: PointerEvent, camera?: Vec2Mutable & { zoom: number }): void;
  static pointerMove(e: PointerEvent, camera?: Vec2Mutable & { zoom: number }): void;
  static pointerUp(e: PointerEvent, camera?: Vec2Mutable & { zoom: number }): void;
  static pointerCancel(e: PointerEvent, camera?: Vec2Mutable & { zoom: number }): void;
  static pointerLeave(e: PointerEvent): void;
}

/** Multipad gamepad input (W3C standard mapping). SharedArrayBuffer-backed like Mouse. */
export declare class Gamepad {
  static readonly MAX_PADS: 4;
  static readonly AXES_PER_PAD: 4;
  static readonly BUTTONS_PER_PAD: 17;
  static readonly STRIDE: number;
  static readonly BUFFER_SIZE: number;
  static readonly DEADZONE: number;
  static readonly BUTTON_DOWN_THRESHOLD: number;

  static readonly A: 0;
  static readonly B: 1;
  static readonly X: 2;
  static readonly Y: 3;
  static readonly LB: 4;
  static readonly RB: 5;
  static readonly LT: 6;
  static readonly RT: 7;
  static readonly SELECT: 8;
  static readonly START: 9;
  static readonly L3: 10;
  static readonly R3: 11;
  static readonly UP: 12;
  static readonly DOWN: 13;
  static readonly LEFT: 14;
  static readonly RIGHT: 15;
  static readonly HOME: 16;

  static initialize(buffer: SharedArrayBuffer | Float32Array | null): void;
  static get isInitialized(): boolean;
  static poll(): void;
  static updateEdgeFlags(): void;

  static isConnected(pad?: number): boolean;
  static getAxis(pad: number, axis: number): number;
  static getButton(pad: number, button: number): number;
  static isButtonDown(pad: number, button: number): boolean;
  static isButtonPressed(pad: number, button: number): boolean;

  static get leftX(): number;
  static get leftY(): number;
  static get rightX(): number;
  static get rightY(): number;

  static get isADown(): boolean;
  static get isBDown(): boolean;
  static get isXDown(): boolean;
  static get isYDown(): boolean;
  static get isLBDown(): boolean;
  static get isRBDown(): boolean;
  static get isLTDown(): boolean;
  static get isRTDown(): boolean;
  static get isSelectDown(): boolean;
  static get isStartDown(): boolean;
  static get isL3Down(): boolean;
  static get isR3Down(): boolean;
  static get isUpDown(): boolean;
  static get isDownDown(): boolean;
  static get isLeftDown(): boolean;
  static get isRightDown(): boolean;
  static get isHomeDown(): boolean;

  static get isAPressed(): boolean;
  static get isBPressed(): boolean;
  static get isXPressed(): boolean;
  static get isYPressed(): boolean;
  static get isLBPressed(): boolean;
  static get isRBPressed(): boolean;
  static get isLTPressed(): boolean;
  static get isRTPressed(): boolean;
  static get isSelectPressed(): boolean;
  static get isStartPressed(): boolean;
  static get isL3Pressed(): boolean;
  static get isR3Pressed(): boolean;
  static get isUpPressed(): boolean;
  static get isDownPressed(): boolean;
  static get isLeftPressed(): boolean;
  static get isRightPressed(): boolean;
  static get isHomePressed(): boolean;
}

export declare class Camera {
  static readonly IDX_ZOOM: 0;
  static readonly IDX_X: 1;
  static readonly IDX_Y: 2;
  static readonly IDX_FOLLOW_X: 3;
  static readonly IDX_FOLLOW_Y: 4;
  static readonly IDX_TARGET_ZOOM: 5;

  /** @param heightScaleY the scene camera's `heightScaleY` (config.camera): screen px a px of height rises (default 0) */
  static initialize(data: Float32Array, canvasWidth?: number, canvasHeight?: number, heightScaleY?: number): void;
  static get isInitialized(): boolean;

  /**
   * zoom, x, y and the edge/center getters read the drawn camera, on every thread: the view on the screen (a follow
   * eased there once a drawn frame, without the shake), or, until a frame has drawn a set made since, the view that set.
   * The zoom setter clamps to [minZoom, maxZoom] and keeps the view's centre (and a follow); a position set (x, y,
   * centerOn, setPosition) ends a follow. The free camera (setFree) is a follow of its own point, made again every frame.
   */
  static get zoom(): number;
  static set zoom(value: number);
  static get targetZoom(): number;
  static set targetZoom(value: number);
  /** Left of the drawn camera's unturned view, world pixels. */
  static get x(): number;
  static set x(value: number);
  /** Top of the drawn camera's unturned view, world pixels. */
  static get y(): number;
  static set y(value: number);

  /** Edges of the drawn camera's unturned view; not the screen's edges when turned. */
  static get minX(): number;
  static get maxX(): number;
  static get minY(): number;
  static get maxY(): number;
  /** Center of the drawn view. The view turns about this point. */
  static get centerX(): number;
  static get centerY(): number;

  static get canvasWidth(): number;
  static set canvasWidth(value: number);
  static get canvasHeight(): number;
  static set canvasHeight(value: number);

  /** The scene's worldWidth and worldHeight (config), the bounds the camera is clamped to. */
  static get worldWidth(): number;
  static get worldHeight(): number;

  /** The smoothing follow and followEntity take when given none, 0 to 1 (0.1). Each thread has its own: set it where they are called. */
  static get smoothing(): number;
  static set smoothing(value: number);

  static get minZoom(): number;
  /** The largest zoom (50). Each thread has its own: set it where the zoom is set and where the follow runs. */
  static get maxZoom(): number;
  static set maxZoom(value: number);

  /**
   * Follow a point: from now on the view is on it at the first drawn frame, then eases toward it every drawn frame, its
   * zoom toward targetZoom; call again to move the point. smoothing: the share of the way closed in a 60 Hz frame (0 to 1, 1 locks; default Camera.smoothing),
   * the same share a second at any frame rate.
   */
  static follow(targetX: number, targetY: number, smoothing?: number): void;
  /**
   * Follow an entity: from now on the view is on it at the first drawn frame it is in, then eases every drawn frame
   * toward where the entity is drawn (with a body or
   * without one, with physics or without), plus lookAheadSec × its velocity (a body's own, else its drawn motion), kept
   * inside the deadzone, its zoom toward targetZoom. Call it once (in onSpawned) or every tick: the same. It lasts until
   * another follow, a position set, clearFollowTarget or the entity's despawn (the view stays where it is drawn); while
   * the entity is not drawn the view holds.
   * smoothing: as follow's.
   */
  static followEntity(index: number, smoothing?: number, lookAheadSec?: number): void;
  /** World-pixel box around the view center; the camera holds while the follow point stays inside. 0 tracks that axis. */
  static setDeadzone(halfWidth: number, halfHeight: number): void;
  /** View punch added when the camera is packed; decays over sim milliseconds. */
  static shake(amplitude: number, durationMs: number): void;
  /** Zoom now (no ease) about the view's centre, and targetZoom with it; a follow goes on. */
  static setZoom(targetZoom: number): void;
  /** View angle in radians. The view turns about its center. */
  static get rotation(): number;
  static set rotation(radians: number);
  static setAngle(radians: number): void;
  static setRotation(radians: number): void;
  /**
   * The free camera on or off: WASD (and the arrows) pan, the wheel zooms toward the pointer. It runs on the main thread
   * (after Scene.update, every frame): turn it on and move it from the scene (create, update). It starts where the view
   * is. While on, it follows its own point every frame: a follow, followEntity or clearFollowTarget made then lasts one
   * frame; a position set (`centerOn`, `setPosition`, x, y) moves its point and the view stays there; `setFreeTarget`
   * eases the view to a point. Off: its last point stays followed until the game's next follow, position set or
   * clearFollowTarget. An option not given keeps its value (maxZoom's is dropped when off).
   * panSpeed: screen px a 60 Hz frame (10); zoomSensitivity: a wheel turn multiplies the zoom by exp(−deltaY × it)
   * (0.001: ~1.1× a notch); smoothing: its follow's (0.15); arrows: the arrows pan too (true); maxZoom: the wheel's cap.
   */
  static setFree(
    enabled: boolean,
    options?: { panSpeed?: number; zoomSensitivity?: number; smoothing?: number; arrows?: boolean; maxZoom?: number }
  ): void;
  /**
   * Move the free camera's point (world px, the view's centre): the view eases there with the free camera's smoothing
   * and WASD pans on from it, to keep a vehicle in view or drag the view while the keys still pan. `centerOn` jumps
   * there instead. Main thread, while the free camera is on: `setFree(true)` starts it where the view is.
   */
  static setFreeTarget(x: number, y: number): void;
  /** Skip the free camera's wheel zoom this frame (call it in Scene.update when the wheel does something else). */
  static pauseFreeZoom(): void;
  /** WASD (and the arrows, when freeArrows) held now. */
  static get isFreePanning(): boolean;
  /** Whether the arrows pan the free camera too (setFree's `arrows`). */
  static get freeArrows(): boolean;
  static set freeArrows(value: boolean);
  /** The followed entity where it is now, or the followed point; null when the camera follows nothing. */
  static getFollowTarget(out?: Partial<CameraFollowTarget> | null): CameraFollowTarget | null;
  /** Stop following: the view stays where it is drawn. A free camera that is on follows its point again next frame. */
  static clearFollowTarget(): void;
  /** Centre the view on a point now (no ease); ends a follow; a free camera pans on from there. */
  static centerOn(targetX: number, targetY: number): void;
  /** The view's top-left now (no ease); ends a follow; a free camera pans on from there. */
  static setPosition(x: number, y: number): void;
  /** isOnScreen, worldToScreen, screenToWorld and getViewportBounds use the drawn camera. */
  static isOnScreen(worldX: number, worldY: number, margin?: number): boolean;
  /**
   * `z`: px of height above the floor point (positive up), drawn z times the camera's heightScaleY higher, as an entity
   * at Transform.z is. Without `out` the result is a shared scratch object; consume it before the next call.
   */
  static worldToScreen(worldX: number, worldY: number, z?: number, out?: Partial<Vec2Mutable> | null): Vec2Mutable;
  /**
   * worldToScreen in place, for hot code: reads the world point at f[at], f[at + 1] and writes its screen point there.
   * No double crosses a call, so a caller out of inlining budget boxes nothing.
   */
  static worldToScreenInPlace(f: Float64Array, at: number): void;
  static screenToWorld(screenX: number, screenY: number, out?: Partial<Vec2Mutable> | null): Vec2Mutable;
  /** World box around the drawn view; with a turned camera, the box around the turned view. */
  static getViewportBounds(out?: CameraViewportBounds): CameraViewportBounds;
}

export declare class Noise2D {
  constructor(seed?: number);
  readonly seed: number;
  reseed(seed: number): this;
  sample(x: number, y: number): number;
  fbm(
    x: number,
    y: number,
    octaves?: number,
    freq?: number,
    amp?: number,
    lacunarity?: number,
    gain?: number
  ): number;
  fillHeight1D(
    out: Float32Array,
    x0: number,
    dx: number,
    count: number,
    ySlice?: number
  ): Float32Array;
  static seed(seed: number): void;
  static sample(x: number, y: number): number;
  static fbm(
    x: number,
    y: number,
    octaves?: number,
    freq?: number,
    amp?: number,
    lacunarity?: number,
    gain?: number
  ): number;
  static fillHeight1D(
    out: Float32Array,
    x0: number,
    dx: number,
    count: number,
    ySlice?: number
  ): Float32Array;
}

export declare class Ray {
  /** Warn when castDir / linecastDir get a direction that is not a unit vector (set from `config.debug.assertRotCSUnit`). */
  static assertRotCSUnit: boolean;
  /** Engine timing, set from `config.debug.collectDetailedStats`: the outermost call of each frame is counted. */
  static collectDetailedStats: boolean;
  static beginFrame(): void;
  /** A borrowed `{ ms, count }`: read it before the next call. */
  static consumeStats(): { ms: number; count: number };

  /**
   * The distance to the first entity hit, -1 when none. `mask`: the layers it sees (bit `Collider.collisionLayer`, default
   * every layer; 0 sees none). `category` (every Ray method and Grid query takes it last): the query's own layers, as
   * Box2D's query filter: an entity whose `Collider.collisionMask` leaves them all out is passed over (default 1, layer 0).
   */
  static cast(
    xFrom: number,
    yFrom: number,
    xTo: number,
    yTo: number,
    maxDist?: number,
    mask?: number,
    category?: number
  ): number;
  static castWithInfo(
    xFrom: number,
    yFrom: number,
    xTo: number,
    yTo: number,
    maxDist?: number,
    mask?: number,
    out?: RayHitInfo | null,
    excludeEntity?: number,
    category?: number
  ): RayHitInfo;
  /**
   * The unit normal of the surface at a {@link Ray.castWithInfo} hit, out of the shape (Box2D's castRayClosest normal), into
   * `hit.normalX`, `hit.normalY` (0, 0 on a miss); returns `hit`. Asked of the hit: castWithInfo does not work it out.
   */
  static hitNormal<T extends RayHitInfo>(hit: T): T;
  static castAll(
    xFrom: number,
    yFrom: number,
    xTo: number,
    yTo: number,
    maxDist?: number,
    maxHits?: number,
    mask?: number,
    out?: RayMultiHitEntry[] | null,
    category?: number
  ): RayMultiHitEntry[];
  static linecast(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    excludeEntities?: Set<number> | number[] | null,
    mask?: number,
    out?: RayLinecastResult | null,
    category?: number
  ): RayLinecastResult;
  /** Like {@link Ray.cast}, with a unit direction and a finite `maxDist` > 0 (skips a square root); -1 when `maxDist` is not finite or is 0. */
  static castDir(x: number, y: number, dirX: number, dirY: number, maxDist: number, mask?: number, category?: number): number;
  /** Like {@link Ray.linecast}, with a unit direction and a length (skips a square root); `excludeEntities` may also be one entity index. */
  static linecastDir(
    x1: number,
    y1: number,
    dirX: number,
    dirY: number,
    rayLength: number,
    excludeEntities?: Set<number> | number[] | number | null,
    mask?: number,
    out?: RayLinecastResult | null,
    category?: number
  ): RayLinecastResult;
  static linecastBetweenEntities(
    entityIndexA: number,
    entityIndexB: number,
    mask?: number,
    out?: RayLinecastResult | null,
    category?: number
  ): RayLinecastResult;
  static hasLineOfSight(entityIndexA: number, entityIndexB: number, mask?: number, category?: number): boolean;
  static getLineOfSightInfo(
    entityIndexA: number,
    entityIndexB: number,
    mask?: number,
    out?: RayLinecastResult | null,
    category?: number
  ): RayLinecastResult;
}

export declare class NavGrid {
  static _currentFrame: number;

  static calculateSABSize(config: NavGridSABConfig, gridWidth: number, gridHeight: number): number;
  static initialize(sab: SharedArrayBuffer | null | undefined, metadata: NavGridInitMetadata): void;
  static setNavWorkerPort(port: MessagePort | null): void;

  static registerStaticFlowfield(name: string, data: NavGridStaticFlowfieldInput): void;
  /** Loads binary ("WEFF") and JSON flowfields, all at once; main thread only. */
  static loadStaticFlowfields(
    flowfieldUrls: Record<string, string>,
    sceneWorldWidth: number,
    sceneWorldHeight: number
  ): Promise<void>;
  static serializeStaticFlowfields(): Record<string, NavGridSerializableStaticFlowfield>;

  /** By name: a game that samples every frame gets the handle once and calls sampleStaticFlowfield. */
  static requestVectorFromStaticFlowfield(
    name: string,
    worldX: number,
    worldY: number,
    outVec: Vec2Mutable
  ): void;
  /**
   * A static flowfield's handle for sampleStaticFlowfield, or -1 when no field has that name. Valid until the scene
   * unloads; a field registered again under the same name keeps it. Ask in a class field initializer
   * (`flowfield = NavGrid.getStaticFlowfieldHandle('roads')`): it runs on every logic worker's copy of the object,
   * onSpawned only on the spawning worker's.
   */
  static getStaticFlowfieldHandle(name: string): number;
  /** out[0], out[1] get the direction (-1..1), or 0, 0 outside the field, where it has none, or for handle -1. */
  static sampleStaticFlowfield(
    handle: number,
    worldX: number,
    worldY: number,
    out: Float64Array | Float32Array
  ): void;
  static reset(): void;

  /**
   * outVec gets the flowfield's vector toward (tx, ty) at (cx, cy): each axis -1..1, not normalized (the 3 x 3 cells'
   * steps averaged). 0, 0 while the field is being computed (it is asked for), at the target or off the grid.
   */
  static requestVector(cx: number, cy: number, tx: number, ty: number, outVec: Vec2Mutable): void;
  static getNextAStarPosition(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    outPos: Vec2Mutable
  ): void;
  static getPathAStar(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    outPath: Vec2Mutable[]
  ): void;

  static getCellAt(x: number, y: number): number;
  static isCellWalkable(cellId: number): boolean;
  static isPositionWalkable(x: number, y: number): boolean;
  static getCellCenter(cellId: number, outPos: Vec2Mutable): void;
  static getGridInfo(): NavGridGridInfo;

  static writeHeader(
    sab: SharedArrayBuffer,
    config: NavGridSABConfig,
    gridWidth: number,
    gridHeight: number
  ): void;
  static setWalkability(cellId: number, walkable: number): void;
  static getWalkabilityArray(): Uint8Array | null;
  static updateNavGrid(entityIndices: number[]): void;
  static invalidate(): void;

  static allocateFlowfieldSlot(targetCell: number): number;
  static writeFlowfieldData(slotIndex: number, vectors: Int8Array): void;
  static allocatePathSlot(fromCell: number, toCell: number): number;
  static writePathData(
    slotIndex: number,
    pathCells: ArrayLike<number>,
    explicitLength?: number
  ): void;

  static getCachedFlowfieldsList(): NavGridCachedFlowfieldEntry[];
  static getCachedPathsList(): NavGridCachedPathEntry[];
  static getFlowfieldForVisualization(slotIndex: number): NavGridFlowfieldVisualization | null;
  static getPathForVisualization(slotIndex: number): Vec2Mutable[] | null;
}

export declare class Grid {
  static cellSize: number;
  static invCellSize: number;
  static gridWidth: number;
  static gridHeight: number;
  static totalCells: number;
  static maxEntitiesPerCell: number;
  static maxNeighbors: number;
  static rowsPerBlock: number;
  static cellByteSize: number;
  static neighborStride: number;
  /** Used by {@link Ray}; treat as read-only in game code. */
  static _gridEntities: Uint16Array | Uint32Array | null;

  static initialize(buffers: GridInitializeBuffers, metadata: GridInitializeMetadata): void;
  static reset(): void;

  static getCellIndex(x: number, y: number): number;
  static getCellCoords(cellIndex: number): { col: number; row: number };
  static getCellCount(cellIndex: number): number;
  static getCellEntity(cellIndex: number, k: number): number;
  static getCellByteOffset(cellIndex: number): number;
  static getCellBase(cellIndex: number): number;

  static addEntityToCell(cellIndex: number, entityId: number): boolean;

  /** Each entity's neighbour row: its count, then its neighbours' ids. Uint32Array with 32-bit entity ids. */
  static get neighborData(): Uint16Array | Uint32Array | null;

  static getNeighborCount(entityId: number): number;
  static getNeighbor(entityId: number, k: number): number;
  static getNeighborOffset(entityId: number): number;
  /** A view of entity `idx`'s neighbour ids into the shared row (nothing allocated): read it this frame. */
  static getNeighborsOfEntityId(idx: number): Uint16Array | Uint32Array;

  static setNeighborCount(entityId: number, count: number): void;
  static setNeighbor(entityId: number, k: number, neighborId: number): void;

  /**
   * The entities whose shape touches the box (x0, y0)..(x1, y1) (either corners), each once, into `out`: Box2d.queryAABB's
   * form, answered on the calling thread from the spatial grid (one or two frames behind physics), waiting for no worker.
   * A collider is tested by its shape (Box2D's overlap with a box: a polygon's skin, a compound body's pieces, a chain's
   * segments); an entity without an active collider by its position. Nothing is allocated.
   * @param mask the collision layers it sees (bit `Collider.collisionLayer`, as Ray's mask; 0 sees none)
   * @param category the query's own layers (default 1, layer 0): a collider whose `collisionMask` leaves them all out is
   *   passed over, as Box2D's query filter does; an entity without an active collider is not
   * @returns how many entities touch the box (it may exceed `out.length`; the first `out.length` are written)
   */
  static queryAABB(x0: number, y0: number, x1: number, y1: number, out: Int32Array, mask?: number, category?: number): number;
  /**
   * The entities whose shape touches the circle, each once, into `out`: Box2d.overlapCircle's form, answered as
   * {@link Grid.queryAABB} is.
   * @param mask the collision layers it sees (0 sees none)
   * @param category the query's own layers (default 1), as {@link Grid.queryAABB}'s
   * @returns how many entities touch the circle (it may exceed `out.length`)
   */
  static overlapCircle(x: number, y: number, radius: number, out: Int32Array, mask?: number, category?: number): number;

  static get cellSleepingData(): Uint8Array | null;
  static getCellSleeping(cellIndex: number): number;
  static setCellSleeping(cellIndex: number, sleeping: number): void;
  static getCellSleepingStats(): GridCellSleepingStats;
  static getSleepingCellCount(): number;
}

/** Keyframe entry in {@link Sun.DEFAULT_COLORS}. */
export interface SunHourColorKeyframe {
  readonly hour: number;
  readonly color: number;
}

/** Byte offsets into the Sun's SharedArrayBuffer. */
export interface SunOffsets {
  readonly ENABLED: 0;
  readonly ANGLE: 4;
  readonly ELEVATION: 8;
  readonly INTENSITY: 12;
  readonly COLOR: 16;
  readonly SHADOW_ALPHA: 20;
  readonly HOUR: 24;
  readonly SHADOW_ANGLE_OFFSET: 28;
  readonly SHADOW_MAX_LENGTH_RATIO: 36;
  readonly SHADOW_DIR_X: 44;
  readonly SHADOW_DIR_Y: 48;
  readonly SHADOW_LENGTH_RATIO: 52;
  readonly SHADOW_ANGLE: 56;
  readonly NIGHT_FACTOR: 60;
  readonly NIGHT_COLOR: 64;
  readonly NIGHT_INTENSITY: 68;
  readonly NIGHT_FROM: 72;
  readonly NIGHT_TO: 76;
  readonly MAX_ELEVATION: 80;
  readonly SKY_LIGHT: 84;
  readonly BASE_AMBIENT: 88;
}

/** Float32 slot indices (byte offset / 4) for Sun SAB. */
export interface SunF32Indices {
  readonly ANGLE: 1;
  readonly ELEVATION: 2;
  readonly INTENSITY: 3;
  readonly SHADOW_ALPHA: 5;
  readonly HOUR: 6;
  readonly SHADOW_ANGLE_OFFSET: 7;
  readonly SHADOW_MAX_LENGTH_RATIO: 9;
  readonly SHADOW_DIR_X: 11;
  readonly SHADOW_DIR_Y: 12;
  readonly SHADOW_LENGTH_RATIO: 13;
  readonly SHADOW_ANGLE: 14;
  readonly NIGHT_FACTOR: 15;
  readonly NIGHT_INTENSITY: 17;
  readonly NIGHT_FROM: 18;
  readonly NIGHT_TO: 19;
  readonly MAX_ELEVATION: 20;
  readonly SKY_LIGHT: 21;
  readonly BASE_AMBIENT: 22;
}

/** Uint32 slot indices (byte offset / 4) for Sun SAB. */
export interface SunU32Indices {
  readonly COLOR: 4;
  readonly NIGHT_COLOR: 16;
}

/** `lighting.sun.night`: the night's own light, added to the scene's without touching `Sun.intensity`. */
export interface SunNightConfig {
  /** Strength at factor 1 (0-1). Default 0, no night light. */
  intensity?: number;
  /** 0xRRGGBB. */
  color?: number;
  /** Sun intensity at which the light starts. Default 0.4. */
  from?: number;
  /** Sun intensity at which it is full. Default 0.1. */
  to?: number;
}

/** Merged scene sun config (after `SUN_DEFAULTS`); passed to {@link Sun.initFromConfig}. */
export interface SunInitConfig {
  enabled?: boolean;
  /** Radians: where the sun is, 0 east, π/2 south (down the screen). Default π. */
  angle?: number;
  /** Radians above the horizon, π/2 overhead. Default π/4. */
  elevation?: number;
  intensity?: number;
  color?: number;
  shadowAlpha?: number;
  startHour?: number;
  /** Radians the sun reaches at noon on a day cycle. Default π/2: overhead. */
  maxElevation?: number;
  /**
   * The share of the sun's light that comes from the sky and lights every surface (faces, sprites with maps) whatever way
   * it faces; the rest depends on where the surface looks. 0 to 1, default 0.4 ({@link Sun.skyLight}).
   */
  skyLight?: number;
  /**
   * Radians the sun's path is turned about the vertical, any number (continuous, like `angle` and `elevation`). Default π:
   * the southern hemisphere's path; 0 puts the sun on the camera's side ({@link Sun.shadowAngleOffset}).
   */
  shadowAngleOffset?: number;
  /**
   * The longest a shadow gets, in heights of what casts it (2: twice as long as it is tall); otherwise the length follows
   * the sun's elevation ({@link Sun.shadowLengthRatio}). Default 2.
   */
  shadowMaxLengthRatio?: number;
  night?: SunNightConfig;
  /** This scene's hour-to-color table, instead of {@link Sun.DEFAULT_COLORS}. */
  colors?: readonly SunHourColorKeyframe[] | null;
}

/**
 * Static sun / directional light + day cycle state, backed by a SharedArrayBuffer.
 * All members are static; there are no instances.
 */
/**
 * Where `renderer.autoQuality` has the quality, on any thread. The renderer writes it; the settings are
 * the scene's config.
 */
export declare class AutoQuality {
  /**
   * The level the renderer draws at: 0 as configured, up to maxLevel, each a step down (the light at half its
   * resolution, the light and shadows every other frame, the frame at 3/4 and 1/2 of renderer.renderScale; a scene
   * without lighting has the last two). 0 with autoQuality off.
   */
  static readonly level: number;
  /** The lowest quality's level: the steps this scene has (0 until the renderer's first frame). */
  static readonly maxLevel: number;
}

export declare class Sun {
  static readonly BYTE_LENGTH: 96;
  static readonly OFFSETS: SunOffsets;
  static readonly F32: SunF32Indices;
  static readonly U32: SunU32Indices;
  static readonly DEFAULT_COLORS: readonly SunHourColorKeyframe[];

  static initialize(sharedArrayBuffer: SharedArrayBuffer): void;
  static get isInitialized(): boolean;

  static get enabled(): boolean;
  static set enabled(value: boolean);
  /** Radians: where the sun is, 0 east, π/2 south (down the screen). */
  static get angle(): number;
  static set angle(value: number);
  /** Radians above the horizon, π/2 overhead. */
  static get elevation(): number;
  static set elevation(value: number);
  static get intensity(): number;
  static set intensity(value: number);
  static get color(): number;
  static set color(value: number);
  static get shadowAlpha(): number;
  static set shadowAlpha(value: number);
  static get hour(): number;
  static set hour(value: number);

  /** Radians the sun reaches at noon on a day cycle, π/2 overhead (lighting.sun.maxElevation). */
  static get maxElevation(): number;
  static set maxElevation(value: number);
  /** What Sun.skyLight reads where no scene set it (no sun buffer): 0.4. */
  static readonly SKY_LIGHT_DEFAULT: number;
  /**
   * The share of the sun's light that comes from the sky, the same on every surface whatever way it faces; the rest
   * depends on where a surface looks (a face's or a sprite's normal). 0 to 1, clamped; 0.4 by default
   * (lighting.sun.skyLight).
   */
  static get skyLight(): number;
  static set skyLight(value: number);
  /** The sun's path turned about the vertical, in radians, any number: π by default (lighting.sun.shadowAngleOffset); 0 puts the sun on the camera's side. */
  static get shadowAngleOffset(): number;
  static set shadowAngleOffset(value: number);
  /**
   * The longest a shadow gets, in heights of what casts it (2: twice as long as it is tall); otherwise the length follows
   * the sun's elevation ({@link Sun.shadowLengthRatio}).
   */
  static get shadowMaxLengthRatio(): number;
  static set shadowMaxLengthRatio(value: number);
  /** 0 by day, 1 by night, from `Sun.intensity` and {@link Sun.nightFrom} / {@link Sun.nightTo}. */
  static get nightFactor(): number;
  /** The night light's strength at factor 1 (0-1); adds to the scene's light, leaves `Sun.intensity` alone. */
  static get nightIntensity(): number;
  static set nightIntensity(value: number);
  /** The night light's color, 0xRRGGBB. */
  static get nightColor(): number;
  static set nightColor(value: number);
  static get nightFrom(): number;
  static set nightFrom(value: number);
  static get nightTo(): number;
  static set nightTo(value: number);
  /**
   * How dark a layer's sun shadow is now (`alphaBySun: 'shadow'`): what the sun's shadow map takes out of the floor as
   * drawn (`shadowAlpha` of the sun's light, against `lighting.baseAmbient` and the night light, each channel no brighter
   * than 1; lamps left out), so a layer drawn in black at it is as dark as the map's shadow. 0 with the sun off or at
   * intensity 0.1 or less.
   */
  static get shadowOpacity(): number;
  /** The factor a layer's `alphaBySun` multiplies its alpha by, 0-1. */
  static alphaFactor(spec: 'shadow' | 'night' | { from: number; to: number }): number;
  /** The night light as it adds to the scene now (color × strength × factor), written into `out` as 0-1 rgb. */
  static nightLightRGB(out: Float32Array): void;
  /** This scene's hour-to-color table instead of {@link Sun.DEFAULT_COLORS}; nothing goes back to the default. */
  static setColors(colors?: readonly SunHourColorKeyframe[] | null): void;

  static get shadowDirX(): number;
  static get shadowDirY(): number;
  /**
   * How long a shadow is now, in heights of what casts it, as the sun's map draws it: 1 / tan(elevation), at most
   * {@link Sun.shadowMaxLengthRatio}.
   */
  static get shadowLengthRatio(): number;
  static get shadowAngle(): number;

  static setTimeOfDay(hour: number): void;
  static initFromConfig(config: SunInitConfig): void;
  static advanceTime(deltaMs: number, speed?: number, dayDurationMinutes?: number): void;
  static get buffer(): SharedArrayBuffer | null;
}

/** Uniform definition in scene `config.layers.<name>.shader.uniforms`. */
export interface LayerUniformDef {
  type?: 'f32' | 'i32' | 'vec2<f32>' | 'vec3<f32>' | 'vec4<f32>' | string;
  value?: number | ArrayLike<number>;
  /** LayersPanel: with `max`, renders a slider (f32 only). */
  min?: number;
  /** LayersPanel: with `min`, renders a slider (f32 only). */
  max?: number;
  /** LayersPanel: slider/number step. */
  step?: number;
  /** LayersPanel: display label (defaults to the uniform name). */
  label?: string;
  /** LayersPanel: tooltip. */
  tip?: string;
  /** LayersPanel: show and edit `-value` (e.g. Y-down buoyancy). */
  negate?: boolean;
  /** LayersPanel: 'check' renders a checkbox writing 0/1. */
  widget?: 'check';
}

/** Per-layer entry in scene `config.layers` (custom layers). */
export interface LayerSceneConfigEntry {
  /** {@link LAYER_KIND}; omitted = sprites (or density / compute from `shader`). */
  kind?: string;
  zIndex?: number;
  blendMode?: number;
  /** A scenery layer's picture (`LAYER_KIND.COVER`, `STATIC`, `TILING`): the name of an `assets.textures` entry. */
  texture?: string;
  /** `kind: LAYER_KIND.TILING`: the picture's scale as it repeats (default 1). */
  tileScale?: number;
  /**
   * `kind: LAYER_KIND.TILING` or `STATIC`: the floor's relief in the light, an RGB normal map twin of
   * `texture` (the same size; x right, y up the picture: green up, z out of the floor), as a tilemap entry's. With
   * lighting, the layer, under the entities, takes each lamp's and the sun's light with that relief; a tiling picture's
   * repeats with it. Wins over a heightMap. Loaded with the scene's assets: a map of another size is an error and a
   * map that does not load leaves the layer out, both said on the console.
   */
  normalMap?: string;
  /**
   * `kind: LAYER_KIND.TILING` or `STATIC`: the floor's relief as heights, a twin of `texture`: WeedJS's
   * 16-bit heights (R·256 + G in 1/64 px) or `{ png, maxHeight }`, a greyscale picture whose white is `maxHeight` px.
   * Its slopes give the normals; a tiling picture's wrap round its edges, so its relief repeats without seams.
   */
  heightMap?: string | { png: string; maxHeight: number };
  /**
   * `kind: LAYER_KIND.PARTICLES`: the capacity of each thread that emits (the page and each logic worker): its ring holds
   * the next power of two of it, at least 64. A ring draws that many particles at once: those of its emits that have not
   * ended and can be in view; past it the oldest are left out (and a warning says so once). What is off screen or has
   * ended takes no room. Default 100000.
   */
  maxParticlesPerThread?: number;
  /**
   * `kind: LAYER_KIND.PARTICLES` with `renderer.ySort`: each particle stands among the entities at the y of its floor
   * (its height does not move it), tested pixel by pixel, so a tree in front of it hides it. Off: the layer draws at its
   * zIndex.
   */
  sortWithEntities?: boolean;
  /** `kind: LAYER_KIND.PARTICLES`: snap each particle's center to the pixel grid. */
  pixelSnap?: boolean;
  ySort?: boolean;
  /**
   * The layer's render target against the canvas (default 1). A shader layer draws its picture at it. A PARTICLES
   * layer under 1, with blend normal or add and not `sortWithEntities`, is drawn into a target that size and composed once
   * (soft smoke at 0.5 costs a quarter of the fill; the layer's alpha then applies to its picture as a whole).
   */
  resolution?: number;
  /** Pixi upsample filter when resolution &lt; 1. Default {@link LAYER_SCALE_MODE}.LINEAR. */
  scaleMode?: LayerScaleMode;
  alpha?: number;
  /**
   * Multiplies the layer's alpha by the sun, each frame: `'shadow'` exactly as dark as a ShadowCaster's sun shadow
   * (draw the layer in opaque black), `'night'` by {@link Sun.nightFactor}, `{ from, to }` a ramp on Sun.intensity, 0 at
   * `from` and 1 at `to` (from > to runs it backwards). `layer.alpha` stays yours. A MESH layer with it composes once.
   */
  alphaBySun?: 'shadow' | 'night' | { from: number; to: number } | null;
  /**
   * `kind: LAYER_KIND.MESH`: the GPU moves each vertex by its height ({@link MeshRenderer.setHeights}) and the sun, as a
   * ShadowCaster's sprite moves: a box's mesh is its shadow, uploaded once. Composes once; `alphaBySun` defaults to `'shadow'`.
   */
  sunProjected?: boolean;
  maxItems?: number;
  dynamicResolution?: Record<string, unknown> | null;
  shader?: {
    fragment?: string;
    /**
     * The look in several passes, in place of `fragment`: each draws into a target the next one samples. `uTexture` is what
     * the pass before drew (the first one's is the layer's own picture, or the frame under a SCREEN layer), `uSource` what
     * the first one read, `uTexelSize` one over `uTexture`'s size in texels. The last pass draws the layer. For SPRITES,
     * MESH, DENSITY, COMPUTE, PARTICLES and SCREEN layers, without `worldRect`.
     */
    passes?: LayerLookPass[];
    /**
     * A LAYER_KIND.SCREEN layer whose fragment only maps a pixel's colour: it defines `vec4 weedPass(vec4 color, vec2 uv)`
     * (GLSL) or `fn weedPass(color: vec4f, uv: vec2f) -> vec4f` (WGSL) and no entry point, samples nothing, and the engine
     * draws it with the consecutive pointwise layers in one full-screen pass that reads the frame once.
     */
    pointwise?: boolean;
    containerBlend?: number;
    /**
     * What builds the density picture: {@link LAYER_DENSITY_SOURCE}.SPRITES (the default) the layer's sprites,
     * {@link LAYER_DENSITY_SOURCE}.LIQUID_FUN LiquidFun's particles, each splatted as a soft disk (`splat`).
     */
    densitySource?: LayerDensitySource;
    /** Kernel controls when densitySource is LIQUID_FUN. */
    splat?: {
      /** World-space soft-disk radius. Default 48. */
      radius?: number;
      /** {@link LAYER_SPLAT_FALLOFF}. Default QUADRATIC. */
      falloff?: LayerSplatFalloff;
      /** Multiply splat RGB by particle tint (default true). */
      useParticleTint?: boolean;
      /** Base opacity before ADD (default 1). */
      intensity?: number;
    };
    uniforms?: Record<string, LayerUniformDef>;
    /** One world-sized rectangle under the fragment shader, moved by the camera. */
    worldRect?: { width: number; height: number };
    /**
     * With `worldRect`, a shader floor's normals for the light: a fragment like `fragment`, over the same
     * rectangle, uniforms and textures, that writes the floor's normal at each pixel as n · 0.5 + 0.5 (x right, y up the
     * picture, z out of the floor) and alpha under 0.5 where it has none. With lighting, the floor takes each lamp's and the
     * sun's light with that relief, under the entities.
     */
    normalFragment?: string | { webgl?: string; webgpu?: string };
    /**
     * With `worldRect`: paint the layer into a canvas-sized texture, again only when the camera, the canvas size, its
     * uniforms or its pictures change; a view that keeps changing (a moving camera, a picture updated every frame, a
     * shader that reads `uTime` or `uDt`) draws to the screen until it holds. Default true; false paints every frame.
     */
    cache?: boolean;
  };
}

/** One pass of a layer's look (`shader.passes`). */
export interface LayerLookPass {
  /**
   * An `assets.shaders` name, or `{ webgl, webgpu }`: a path for each backend. A path given as a string is not
   * fetched: the load throws that the shader was not loaded (name it in `assets.shaders`).
   */
  fragment: string | { webgl?: string; webgpu?: string };
  /** Its target's size over the layer's, over 0 and up to 1 (default 1): a blur at half size. Not on the last pass. */
  resolution?: number;
}

/** Built-in layer config shape (same keys as `DEFAULT_LAYERS` entries). */
export interface LayerBuiltInConfigEntry {
  zIndex?: number;
  blendMode?: number;
  ySort?: boolean;
  resolution?: number;
  alpha?: number;
  shader?: LayerSceneConfigEntry['shader'];
  /** Scenery kind, e.g. {@link LAYER_KIND}.TILEMAP. */
  kind?: string;
  tilemap?: string;
  texture?: string;
  scale?: number | { x?: number; y?: number };
  layers?: string[];
  parallax?: number | { x?: number; y?: number };
  /** A tilemap: false draws its pages every frame. Default: painted into a canvas-sized picture while the camera holds. */
  cache?: boolean;
}

export interface LayerUniformMapEntry {
  offset: number;
  size: number;
}

/** One layer row in metadata sent to workers. */
export interface LayerSerializableLayerMeta {
  id: number;
  name: string;
  builtIn: boolean;
  /** A {@link LAYER_KIND}. */
  kind: string;
  zIndex: number;
  blendMode: string;
  containerBlendMode: string;
  hasShader: boolean;
  ySort: boolean;
  resolution: number;
  scaleMode: LayerScaleMode;
  alpha: number;
  hasRenderQueue: boolean;
  feederKind?: number;
  maxItems: number;
  uniformMap: Record<string, LayerUniformMapEntry> | null;
  shaderFragment: string | null;
  shaderName: string | null;
  dynamicResolution: Record<string, unknown> | null;
  uniformTypes: Record<string, string> | null;
  densitySource: LayerDensitySource;
  splat: {
    radius: number;
    falloff: LayerSplatFalloff;
    useParticleTint: boolean;
    intensity: number;
  } | null;
}

export interface LayerSerializableMetadata {
  count: number;
  entitiesId: number;
  layers: (LayerSerializableLayerMeta | undefined)[];
}

/** Return value of {@link Layer.getSerializableData}. */
export interface LayerSerializableData {
  configSAB: SharedArrayBuffer;
  uniformSABs: Record<number, SharedArrayBuffer>;
  metadata: LayerSerializableMetadata;
}

/** Argument to {@link Layer.initializeFromBuffers} (worker init). */
export type LayerWorkerInitBuffers = LayerSerializableData;

/**
 * Rendering layer facade (per-layer id + name) with SAB-backed properties.
 * Use static methods for registry; built-in layers are exposed as static getters.
 */
export declare class Layer {
  readonly id: number;
  readonly name: string;
  /** Set during `_register`; built-in layers are `true`. */
  readonly _builtIn: boolean;

  constructor(id: number, name: string);

  get zIndex(): number;
  /** Draw order against the other layers. Any worker; the renderer moves every object of the layer. Throws unless finite. */
  set zIndex(value: number);
  get resolution(): number;
  /**
   * A look layer's render-texture scale (viewport × this). Any worker; the renderer remakes the layer's render
   * textures before it next draws the layer. Layers without a look shader ignore it. Throws unless finite and > 0.
   */
  set resolution(value: number);
  get scaleMode(): LayerScaleMode;
  get alpha(): number;
  set alpha(value: number);
  get visible(): boolean;
  set visible(value: boolean);
  get hasShader(): boolean;
  get ySort(): boolean;
  /**
   * Whether the layer's sprites draw in y order. Any worker, for a layer that is `ySortable`; turning another on throws.
   */
  set ySort(value: boolean);
  /**
   * Whether `ySort` can change at run time: a layer with a sprite queue that started sorted (its config's ySort,
   * renderer.ySort for entities), so the scene reserved its painter at load.
   */
  get ySortable(): boolean;
  get available(): boolean;
  get blendMode(): string;
  /**
   * How the layer's picture blends onto the scene, by name: 'normal', 'add', 'multiply', 'screen', 'erase', 'normal-npm',
   * 'add-npm', 'screen-npm', 'none', 'min' or 'max' (BLEND_MODES). Any worker; applied to every object of the layer.
   * Throws on another name.
   */
  set blendMode(value: string);
  get blendModeId(): number;
  get containerBlendMode(): string;
  /** The blend the layer's pieces draw with into its render texture (config shader.containerBlend), by name, as blendMode. */
  set containerBlendMode(value: string);
  get containerBlendModeId(): number;
  get hasRenderQueue(): boolean;
  get builtIn(): boolean;
  /** What the layer holds now: a {@link LAYER_KIND}. Setting a scenery picture changes it. */
  get kind(): string;
  get densitySource(): LayerDensitySource;
  /** A compute layer's source ({@link LAYER_COMPUTE_SOURCE}), or null. */
  get computeSource(): typeof LAYER_COMPUTE_SOURCE[keyof typeof LAYER_COMPUTE_SOURCE] | null;
  /** A compute layer's pass list and module names (read-only mirror of its config), or null. */
  get compute(): Readonly<Record<string, unknown>> | null;
  get splat(): {
    radius: number;
    falloff: LayerSplatFalloff;
    useParticleTint: boolean;
    intensity: number;
  } | null;

  setUniform(name: string, value: number | ArrayLike<number>): this;
  getUniform(name: string): number | Float32Array | undefined;
  setSplatRadius(worldPx: number): this;

  /**
   * Copy a rectangle of a picture from a shared array into the layer's texture (`shader.textures` or `compute.textures`),
   * no x, y, width, height for the whole picture. Joins a copy the renderer has not taken yet. `bytes` is a field of a
   * SharedResource the game just edited.
   */
  updateTexture(name: string, bytes: ArrayBufferView, x?: number, y?: number, width?: number, height?: number): this;
  /** Copy a shared array into the layer's named compute buffer; no offset and count for the whole buffer. */
  updateBuffer(name: string, bytes: ArrayBufferView, offset?: number, count?: number): this;

  /** Scenery layers (`kind` cover, static, tiling, tilemap): a world-stretched picture that does not tile. */
  setStatic(textureId: string, opts?: number | { parallax?: number | { x?: number; y?: number } }): void;
  /** A picture that fills the viewport, with optional pan and zoom parallax. */
  setCover(
    textureOrOpts:
      | string
      | {
          texture?: string;
          textureId?: string;
          parallax?: number | { x?: number; y?: number };
          margin?: number;
          zoomParallax?: number;
        }
  ): void;
  /** A repeating picture; the second argument is the tile scale, or the options. */
  setTiling(
    textureId: string,
    tileScaleOrOpts?: number | { tileScale?: number; parallax?: number | { x?: number; y?: number } }
  ): void;
  /** Tiled map as native GPU GID pages. Resolves after the pixi worker uploads pages. */
  setTilemap(
    tilemapId: string,
    options?: {
      scale?: number | { x: number; y?: number };
      layers?: string[];
      parallax?: number | { x?: number; y?: number };
      /** false: the pages draw every frame. Default: painted into a canvas-sized picture while the camera holds. */
      cache?: boolean;
    }
  ): Promise<void>;
  /** Remove the scenery picture. */
  clear(): void;

  static readonly MAX_LAYERS: 16;
  static entitiesId: number;
  static count: number;
  static initialized: boolean;

  /** The built-in layers by name; a scene's own layers are the dynamic names below. */
  static get decals(): Layer;
  static get castedShadows(): Layer;
  static get entities(): Layer;
  static get lighting(): Layer;
  /** A layer the scene declared in `config.layers`, by its name (set at init; `Layer.water`). Not typed more closely: a name can be any. */
  static [layerName: string]: any;

  static get(name: string): Layer | null;
  static getById(id: number): Layer | null;
  static getAll(): Layer[];
  static getId(name: string): number;
  static getName(id: number): string | null;
  static getCustomLayers(): Layer[];
  static isLiquidFunDensityLayer(layerId: number): boolean;
  static feederKind(layerId: number): number;
  static resolveOne(entry: string | number, kind?: number): number;
  static resolveSubscriptions(
    opts: { layer?: string | number; layers?: Array<string | number> } | null | undefined,
    kind?: number
  ): number;

  static initializeFromConfig(
    layersConfig?: Record<string, LayerSceneConfigEntry>,
    builtInLayers?: Record<string, LayerBuiltInConfigEntry>,
    defaultYSorting?: boolean
  ): typeof Layer;

  static getSerializableData(): LayerSerializableData;
  static initializeFromBuffers(data: LayerWorkerInitBuffers | null | undefined): void;
  static reset(): void;
}

/** The type of a tilemap's layers (getLayer, getLayers): the package exports no such class, so it is no value to import. */
export interface TileMapLayer {
  readonly name: string;
  readonly data: Int32Array;
  readonly mapWidth: number;
  readonly mapHeight: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly visible: boolean;
  readonly opacity: number;

  getTileId(worldX: number, worldY: number): number;
  getTileIdAt(tileX: number, tileY: number): number;
  hasTile(worldX: number, worldY: number): boolean;
  hasTileAt(tileX: number, tileY: number): boolean;
}

export interface SpriteAnimationData {
  /** Its index in its sheet. */
  index: number;
  frameCount: number;
  /** Its frames' names in the atlas. */
  frames: string[];
}

export interface SpriteSheetRuntimeData {
  name: string;
  /** The camera its art was drawn for, null for the scene's. */
  artCamera: { floorScaleY: number; heightScaleY: number } | null;
}

/**
 * A sound declared once in `static audios` (AU-2): `play(name, x, y, z)` takes the rest from here. A key, a channel or a
 * value that is not one throws when the scene loads, naming the sound.
 */
export interface SoundDeclaration {
  /** One url, or several: each play picks one of them, never the one it played before. */
  src: string | readonly string[];
  /** A channel declared in `audio.channels`. Default: the first. */
  channel?: string;
  /** Default 1. */
  volume?: number;
  /** The playback rate, or a range `[lowest, highest]` each play draws from. Default 1. */
  pitch?: number | readonly [number, number];
  /** Plays until `stop(name)`. Default false. */
  loop?: boolean;
  /**
   * At most one play in this many ms (on the mixer's clock, for every thread together); a play 1.5 times as loud as the
   * last one gets through anyway. Default: 45 for a play with a place, none without one. 0: no limit.
   */
  minMsBetweenPlays?: number;
  /**
   * How far from the camera (world px, on the floor's measure, height included) a play with a place is heard. Its volume
   * halves a fifth of the way out and is 0 at the radius. Default 3000.
   */
  radius?: number;
}

/** `static audios`: each sound by name, as a url or a {@link SoundDeclaration}. */
export type SoundManifest = Record<string, string | SoundDeclaration>;

export declare class TileMap {
  readonly id: number;
  readonly name: string;
  readonly mapWidth: number;
  readonly mapHeight: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly tilesets: TileMapTilesetInfo[];

  getLayer(name: string): TileMapLayer | null;
  getLayerNames(): string[];
  getLayers(): TileMapLayer[];
  getTileId(worldX: number, worldY: number, layerName?: string): number;
  /** Reused object; copy fields if you need to retain across calls. */
  getAllTileIds(worldX: number, worldY: number): Record<string, number>;
  worldToTile(
    worldX: number,
    worldY: number,
    out: { tileX: number; tileY: number }
  ): { tileX: number; tileY: number };
  tileToWorld(tileX: number, tileY: number, out: Vec2Mutable): Vec2Mutable;

  static count: number;
  static initialized: boolean;
  /**
   * A tilemap of the scene's `assets.tilemaps`, by its name (`TileMap.myTilemap`), and each of its layers the same way on it
   * (`TileMap.myTilemap.walls`), for hot loops. A name that clashes with a member is skipped: use {@link TileMap.get}.
   */
  static [tilemapName: string]: any;
  static get(name: string): TileMap | null;
  static getById(id: number): TileMap | null;
  static getAll(): TileMap[];
  static initializeFromLoaded(loadedTilemaps: Record<string, TileMapLoadedEntry>): void;
  static getSerializableData(): TileMapSerializableData | null;
  static initializeFromBuffers(data: TileMapSerializableData | null | undefined): void;
  static reset(): void;
}

export declare class SpriteSheetRegistry {
  /** The atlas's sheets by name, 'bigAtlas' (all of it) first. */
  static readonly spritesheets: ReadonlyMap<string, SpriteSheetRuntimeData>;
  static spritesheetNames: string[];
  static spritesheetNameToId: Map<string, number>;

  /** The index of a sheet's animation (what animationState holds), or undefined, reported, for a name it lacks. */
  static getAnimationIndex(sheetName: string, animName: string): number | undefined;
  static getAnimationName(sheetName: string, index: number): string | undefined;
  static getAnimationData(sheetName: string, animName: string): SpriteAnimationData | undefined;
  static getAnimationNames(sheetName: string): string[];
  static hasAnimation(sheetName: string, animName: string): boolean;
  /** First-frame size in px, cached by number (no allocation on a repeat call). */
  static frameSizeOf(spritesheetId: number, animIndex: number): { w: number; h: number } | null;
  static serialize(): Record<string, unknown>;
  static deserialize(serialized: Record<string, unknown> | null | undefined): void;
  static clearForSceneUnload(): void;
  static getSpritesheetNames(): string[];
  static validateSpriteConfig(entityName: string, spriteConfig: Record<string, unknown>): void;
  static registerSpritesheetId(name: string): number;
  static getSpritesheetId(name: string): number;
  static getSpritesheetName(id: number): string;
  /**
   * The camera a sheet's pictures and maps were drawn for (its assets entry's or json's artCamera), by name
   * or id, on every worker; null when it has none (the scene's own).
   */
  static artCameraOf(sheet: string | number): { floorScaleY: number; heightScaleY: number } | null;
  static getFrameName(sheetName: string, animName: string, frameIndex?: number): string | null;
  static getBigAtlasAnimName(sheetName: string, animName: string): string | null;
  static getAnimationFrameCount(sheetName: string, animName: string): number;
  static getTextureId(textureName: string): number;
}

export declare class AdobeAnimRegistry {
  static assets: Map<string, AdobeAnimSerializedClip>;
  static assetNames: string[];
  static assetNameToId: Map<string, number>;

  static clearForSceneUnload(): void;
  static register(name: string, asset: AdobeAnimSerializedClip): number;
  static getAssetId(name: string): number;
  static getAsset(assetOrId: string | number): AdobeAnimSerializedClip | null;
  static getClipId(assetOrId: string | number, clipName: string): number;
  static getClipName(assetOrId: string | number, clipId: number): string | null;
  static getClipFrameCount(assetOrId: string | number, clipId: number): number;
  static getClipFrameRate(assetOrId: string | number, clipId: number): number;
  static getClipBounds(assetOrId: string | number, clipId: number): AdobeAnimClipBounds | null;
  static getAssetBounds(assetOrId: string | number): AdobeAnimAssetBounds | null;
  static serialize(): AdobeAnimSerializedBundle;
  static deserialize(serialized: AdobeAnimSerializedBundle | null | undefined): void;
}

export declare class BigAtlasInspector {
  static panel: HTMLDivElement | null;
  /** The atlas's pages, a canvas each (`await scene.bigAtlasInspect()`): one shown at a time. */
  static show(atlasCanvases: HTMLCanvasElement[], atlasJson: BigAtlasJson): void;
  static hide(): void;
  static toggle(atlasCanvases: HTMLCanvasElement[], atlasJson: BigAtlasJson): void;
}

export declare class SoundManager {
  static readonly HEADER_SIZE: 4;
  static readonly HEADER_DROPPED: 1;
  static readonly HEADER_MIX_GAIN: 2;
  static readonly HEADER_MASTER_VOL: 3;
  static readonly SLOT_SIZE: 10;
  static readonly STATE_FREE: 0;
  static readonly STATE_PLAYING: 1;
  static readonly STATE_CLAIMING: 2;

  static setEnabled(enabled: boolean): void;
  static initializeAutoplayGate(): void;
  static isAudioUnlocked(): boolean;
  static initializeAudioWorklet(
    maxSlots?: number,
    mixGain?: number,
    masterVolume?: number
  ): Promise<boolean>;
  static getSlotSABConfig(): SoundManagerSlotSABConfig | null;
  static initializeSlotSAB(config: SoundManagerSlotSABConfig | null | undefined): void;
  /** A declared sound's index (`play` takes it in place of the name), or -1. */
  static getSoundId(name: string): number;
  static loadManifest(manifest: SoundManifest | null | undefined): Promise<void>;
  /**
   * Play a sound declared in `static audios`: its channel, volume, pitch, loop and recordings come from there. x and y
   * are its place in the world (left out: not spatial, a button's click); z its height above the floor.
   * Its voice (for stopVoice, follow, setVoiceVolume…), or -1 (disabled, unknown, a one-shot past its radius, or dropped
   * by a full channel). A loop past its radius keeps its voice, silent, and sounds when the camera comes.
   */
  static play(name: string | number, x?: number, y?: number, z?: number): number;
  /** Fade out every voice of a declared sound (a few ms). */
  static stop(name: string): void;
  /** Fade out every voice. */
  static stopAll(): void;
  /** Pause every channel but those in `except` (a pause menu's music). scene.pause() and Time.scale touch no sound. */
  static pauseAll(options?: { except?: string | string[] }): void;
  static resumeAll(): void;
  /** Fade out one voice. A voice whose sound has ended (its slot plays another since) does nothing, here and below. */
  static stopVoice(voice: number): void;
  /** The voice follows the entity (its Transform x, y, z, every audio block). When the entity despawns, a loop fades out. */
  static follow(voice: number, entityIndex: number): void;
  /** Move a voice to a place (it stops following an entity). */
  static moveVoice(voice: number, x: number, y: number, z?: number): void;
  /** A voice's volume (0..1, before the distance), ramped. */
  static setVoiceVolume(voice: number, volume: number): void;
  /** A voice's playback rate (0.25..4). */
  static setVoicePitch(voice: number, rate: number): void;
  static unload(name: string): void;
  static unloadMany(names: string[]): void;
  static unloadAll(): void;
  static reset(): void;
  static getActiveSlotCount(): number;
  static getMetrics(): SoundManagerMetrics;
  static setMixGain(value: number): void;
  static getMixGain(): number;
  static setMasterVolume(value: number): void;
  static getMasterVolume(): number;
  static setMuted(muted: boolean): void;
  static isMuted(): boolean;
  /** Channel handle by name (declared in `audio.channels`); an undeclared name warns and reads/writes nothing. */
  static channel(name: string): AudioChannel;
  /** The declared channel names, in declaration order. */
  static listChannels(): string[];
  /** The master compressor's linear gain written by the worklet; 1 = not cutting. */
  static getMasterReduction(): number;
  /** Zero the count of sounds dropped by a full channel (`getMetrics().dropped`). */
  static clearDropped(): void;
  /** Full teardown for engine shutdown (a scene switch uses {@link SoundManager.reset} and keeps the AudioContext). */
  static dispose(): Promise<void>;
  static getChannelSAB(): SharedArrayBuffer | null;
}

export interface SaveMeta {
  id: string;
  scene: string;
  savedAt: string;
  bytes: number;
  engineVersion: string;
  entityCount?: number;
  particleCount?: number;
}

export declare class SaveStore {
  static list(): Promise<SaveMeta[]>;
  static listForScene(sceneName: string): Promise<SaveMeta[]>;
  static put(
    slotId: string,
    blob: Uint8Array | ArrayBuffer,
    meta: Partial<SaveMeta> & { scene: string },
  ): Promise<SaveMeta>;
  static get(slotId: string): Promise<Uint8Array | null>;
  static getMeta(slotId: string): Promise<SaveMeta | null>;
  static remove(slotId: string): Promise<void>;
  static downloadSave(blob: Uint8Array | Blob, filename?: string): void;
  static parseUploadedFile(file: File | Blob): Promise<Uint8Array>;
}

export function saveGame(
  scene: Scene,
  slotId?: string,
  /**
   * allEntities: every entity, not only the serializable types (shouldSaveEntity is not asked).
   * instanceFields: also each logic worker's plain JS fields on instances. Hot reload uses both.
   */
  options?: { allEntities?: boolean; instanceFields?: boolean },
): Promise<{ meta: SaveMeta; bytes: number; entityCount: number; particleCount: number }>;
/** Remounts the scene (a class or a module URL) from a slot; options: loadScene's data and params for it. */
export function loadGame(
  gameEngine: GameEngine,
  SceneClassOrUrl: typeof Scene | string,
  slotId: string,
  options?: { data?: unknown; params?: string | URLSearchParams },
): Promise<unknown>;
/**
 * One entity type's saved entities (save format 6): their indices when saved, and for each component one typed
 * array per field with every saved entity's values, in the indices' order, of the live column's kind. Transform's pose
 * (x, y, rotC, rotS) and RigidBody's vx, vy, angularVelocity and sleeping are fields of those components.
 */
export interface SavedEntityTable {
  typeName: string;
  indices: Uint32Array;
  components: Array<{
    name: string;
    /** The component's schema fingerprint when saved; a load that finds another one warns and applies best-effort. */
    fingerprint: number | null;
    fields: Array<{
      name: string;
      /** Elements per entity: values.length is indices.length × length. */
      length: number;
      /** The field holds entity indices, which a load maps to the entities' new ones. */
      entityId: boolean;
      values:
        | Int8Array
        | Uint8Array
        | Uint8ClampedArray
        | Int16Array
        | Uint16Array
        | Int32Array
        | Uint32Array
        | Float32Array
        | Float64Array;
    }>;
  }>;
}

export function buildSavePayload(scene: Scene, globals?: Record<string, unknown>): unknown;
export function encodeSave(payload: unknown): Promise<Uint8Array>;
export function decodeSave(blob: Uint8Array): Promise<unknown>;

export const SaveGame: {
  SaveStore: typeof SaveStore;
  saveGame: typeof saveGame;
  loadGame: typeof loadGame;
  buildSavePayload: typeof buildSavePayload;
  encodeSave: typeof encodeSave;
  decodeSave: typeof decodeSave;
};

/**
 * Keyboard state. `Keyboard.a` (held now) for a key named in code, `isDown(name)` / `isPressed(name)` (pressed this
 * frame) for a name held in a variable. Every key of the scene key map has its getter, stamped in
 * {@link Keyboard.initialize} (no Proxy).
 */
export declare class Keyboard {
  static initialize(inputData: Int32Array | null, keyIndexMap: Record<string, number> | null): void;
  static isDown(key: string): boolean;
  static isPressed(key: string): boolean;
  static updateEdgeFlags(): void;
  // Held keys, one getter each (stamped in initialize from the scene key map): `if (Keyboard.a) ...`.
  // Letters, also upper case (Keyboard.A is Keyboard.a).
  static readonly a: boolean;
  static readonly b: boolean;
  static readonly c: boolean;
  static readonly d: boolean;
  static readonly e: boolean;
  static readonly f: boolean;
  static readonly g: boolean;
  static readonly h: boolean;
  static readonly i: boolean;
  static readonly j: boolean;
  static readonly k: boolean;
  static readonly l: boolean;
  static readonly m: boolean;
  static readonly n: boolean;
  static readonly o: boolean;
  static readonly p: boolean;
  static readonly q: boolean;
  static readonly r: boolean;
  static readonly s: boolean;
  static readonly t: boolean;
  static readonly u: boolean;
  static readonly v: boolean;
  static readonly w: boolean;
  static readonly x: boolean;
  static readonly y: boolean;
  static readonly z: boolean;
  static readonly A: boolean;
  static readonly B: boolean;
  static readonly C: boolean;
  static readonly D: boolean;
  static readonly E: boolean;
  static readonly F: boolean;
  static readonly G: boolean;
  static readonly H: boolean;
  static readonly I: boolean;
  static readonly J: boolean;
  static readonly K: boolean;
  static readonly L: boolean;
  static readonly M: boolean;
  static readonly N: boolean;
  static readonly O: boolean;
  static readonly P: boolean;
  static readonly Q: boolean;
  static readonly R: boolean;
  static readonly S: boolean;
  static readonly T: boolean;
  static readonly U: boolean;
  static readonly V: boolean;
  static readonly W: boolean;
  static readonly X: boolean;
  static readonly Y: boolean;
  static readonly Z: boolean;
  // Digits and punctuation by brackets: Keyboard['0'], Keyboard['/'].
  static readonly '0': boolean;
  static readonly '1': boolean;
  static readonly '2': boolean;
  static readonly '3': boolean;
  static readonly '4': boolean;
  static readonly '5': boolean;
  static readonly '6': boolean;
  static readonly '7': boolean;
  static readonly '8': boolean;
  static readonly '9': boolean;
  static readonly '-': boolean;
  static readonly '=': boolean;
  static readonly '[': boolean;
  static readonly ']': boolean;
  static readonly '\\': boolean;
  static readonly ';': boolean;
  static readonly '\'': boolean;
  static readonly ',': boolean;
  static readonly '.': boolean;
  static readonly '/': boolean;
  static readonly '`': boolean;
  // The space bar is Keyboard[' '], Keyboard.space or Keyboard.spacebar.
  static readonly ' ': boolean;
  static readonly space: boolean;
  static readonly spacebar: boolean;
  static readonly enter: boolean;
  static readonly return: boolean;
  static readonly escape: boolean;
  static readonly tab: boolean;
  static readonly backspace: boolean;
  static readonly delete: boolean;
  static readonly shift: boolean;
  static readonly control: boolean;
  static readonly ctrl: boolean;
  static readonly ctl: boolean;
  static readonly alt: boolean;
  static readonly meta: boolean;
  static readonly arrowup: boolean;
  static readonly arrowdown: boolean;
  static readonly arrowleft: boolean;
  static readonly arrowright: boolean;
  static readonly f1: boolean;
  static readonly f2: boolean;
  static readonly f3: boolean;
  static readonly f4: boolean;
  static readonly f5: boolean;
  static readonly f6: boolean;
  static readonly f7: boolean;
  static readonly f8: boolean;
  static readonly f9: boolean;
  static readonly f10: boolean;
  static readonly f11: boolean;
  static readonly f12: boolean;
  static readonly pageup: boolean;
  static readonly pagedown: boolean;
  static readonly home: boolean;
  static readonly end: boolean;
}

// --- Components ---

export declare class Transform extends Component {
  // The setters by index (the entity's setters call these): the pose, and on an entity with a body the body's pose too.
  // The pose (x, y, z, rotation, rotC, rotS) is written only with these methods or the entity's setters, which
  // tell the engine the entity moved: the frame drawn copies only those. Its columns are read-only here; a value
  // written into one by index is seen by logic but not drawn.
  static setX(index: number, x: number): void;
  static setY(index: number, y: number): void;
  static setPosition(index: number, x: number, y: number): void;
  /** `entity.z = z` by index: refused, with a warning, for a child. */
  static setZ(index: number, z: number): void;
  static setRotation(index: number, radians: number): void;
  static setRotationCS(index: number, c: number, s: number): void;
  /** Move entity `index` by (dx, dy) px: its x and y plus the offsets, as `setPosition` writes them. */
  static moveBy(index: number, dx: number, dy: number): void;
  static setParent(index: number, parent: GameObject | number | null): void;
  /** The columns the engine allocates; the pose (x, y, rotation, rotC, rotS) lives in the physics engine's memory. */
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    entityType: typeof Uint8Array;
    parent: { type: typeof Uint16Array | typeof Uint32Array; entityId: true };
    localX: typeof Float32Array;
    localY: typeof Float32Array;
    localRotation: typeof Float32Array;
    z: typeof Float32Array;
    localZ: typeof Float32Array;
  };
  /** 0 = inactive, 1 = active, 2 while its despawn runs. */
  static active: Uint8Array;
  static entityType: Uint8Array;
  /**
   * The entity each one follows, or the "no entity" id of the scene's width (0xffff, or 0xffffffff with 32-bit
   * ids). Written through `transform.parent`; a saved game remaps it.
   */
  static parent: Uint16Array | Uint32Array;
  /** Where each child sits in its parent's frame: px, turned with the parent. */
  static localX: Float32Array;
  static localY: Float32Array;
  /** Each child's turn relative to its parent, radians. */
  static localRotation: Float32Array;
  /**
   * Each entity's height above the floor, px, positive up. A root's is the game's; a child's is its parent's
   * z plus its localZ, which logic composes at the end of its frame (no rotation term).
   */
  static readonly z: Readonly<Float32Array>;
  /** Each child's height over its parent, px. */
  static localZ: Float32Array;
  /** In the physics engine's memory once physics has loaded. Read-only: written with setX, setY, setPosition, moveBy. */
  static readonly x: Readonly<Float32Array>;
  static readonly y: Readonly<Float32Array>;
  /** Radians (physics writes rotC/rotS; this is their angle). Read-only: written with setRotation. Prefer rotC/rotS. */
  static readonly rotation: Readonly<Float32Array>;
  /** Cos/sin of body angle (`b2Rot`); SoA truth for facing. Read-only: written with setRotation, setRotationCS. */
  static readonly rotC: Readonly<Float32Array>;
  static readonly rotS: Readonly<Float32Array>;
  /**
   * Its position, px (`entity.x`, `entity.y`). A set goes through {@link Transform.setX} / {@link Transform.setY}, which
   * mark the move for the frame drawn. A child's pose is composed (its parent's plus its local offset): a write to it is
   * put back, with a warning.
   */
  get x(): number;
  set x(value: number);
  get y(): number;
  set y(value: number);
  /** Radians (`entity.rotation`). A set goes through {@link Transform.setRotation}; a child's is put back, as x. */
  get rotation(): number;
  set rotation(value: number);
  /** Cos of its rotation. Read-only: set `rotation`, or {@link Transform.setRotationCS} by index. */
  get rotC(): number;
  /** Sin of its rotation. Read-only, as rotC. */
  get rotS(): number;
  /**
   * The entity this one follows, as its index (`GameObject.get(index)` gives the entity), or
   * null. Set an entity or its index to link it where it is: its local offset is taken from the two poses, and from then
   * on it is at the parent's position plus that offset, turned by the parent's rotation, every frame, with physics or
   * without. Trees of
   * any depth: a parent may follow another; any live entity may be a parent, with a body or without one (a group, a
   * pivot). The child has no body, or a kinematic one (`isKinematic`, driven by velocity so it pushes what it meets);
   * a dynamic or static child warns once and does not link (join it with a joint). A
   * link that would close a loop (an entity under itself) throws. null unlinks it, and it stays where it is. A child's
   * own pose writes (x, y, rotation, setPosition, moveKinematicTo) are ignored with a warning; a despawn takes the whole
   * subtree within a frame.
   */
  get parent(): number | null;
  set parent(value: GameObject | number | null);
  /** Its offset in the parent's frame, px (turned with the parent). Physics places it there after its next step. */
  get localX(): number;
  set localX(value: number);
  get localY(): number;
  set localY(value: number);
  /** Its turn relative to the parent, radians: its rotation is the parent's plus this. */
  get localRotation(): number;
  set localRotation(value: number);
  /** Height above the floor, px (`entity.z`); read-only for a child. */
  get z(): number;
  set z(value: number);
  /** A child's height over its parent, px. Physics composes its z after its next step. */
  get localZ(): number;
  set localZ(value: number);
}

export declare class RigidBody extends Component {
  /** The columns the engine allocates; `vx`, `vy`, `angularVelocity`, `sleeping` and `speed` live in the physics engine's memory. */
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    static: typeof Uint8Array;
    ax: typeof Float32Array;
    ay: typeof Float32Array;
    px: typeof Float32Array;
    py: typeof Float32Array;
    pRotation: typeof Float32Array;
    angularAccel: typeof Float32Array;
    mass: typeof Float32Array;
    invMass: typeof Float32Array;
    inertia: typeof Float32Array;
    invInertia: typeof Float32Array;
    linearDamping: typeof Float32Array;
    angularDamping: typeof Float32Array;
    fixedRotation: typeof Uint8Array;
    sleepThreshold: typeof Float32Array;
    kinematic: typeof Uint8Array;
  };
  static active: Uint8Array;
  /** SoA column: `RigidBody.static[index]` — `0` dynamic, `1` static. */
  static static: Uint8Array;
  /**
   * `1` for a kinematic body: moved by its velocity alone (forces, gravity and contacts do not move it), it
   * pushes the dynamic bodies it meets. Static and kinematic exclude each other.
   */
  static kinematic: Uint8Array;
  /** In the physics engine's memory once physics has loaded. */
  static vx: Float32Array;
  static vy: Float32Array;
  static ax: Float32Array;
  static ay: Float32Array;
  static px: Float32Array;
  static py: Float32Array;
  static pRotation: Float32Array;
  /** In the physics engine's memory once physics has loaded. */
  static angularVelocity: Float32Array;
  static angularAccel: Float32Array;
  static mass: Float32Array;
  static invMass: Float32Array;
  static inertia: Float32Array;
  static invInertia: Float32Array;
  static linearDamping: Float32Array;
  static angularDamping: Float32Array;
  static fixedRotation: Uint8Array;
  /**
   * In the physics engine's memory once physics has loaded (zeros with physics off): px/s, sqrt(vx² + vy²), written by Box2D when a registered
   * type sets `static deriveSpeed = true`, else 0.
   */
  static speed: Float32Array;
  /** In the physics engine's memory once physics has loaded. */
  static sleeping: Uint8Array;
  static sleepThreshold: Float32Array;
  static syncMassFromCollider(index: number): boolean;
  /**
   * Push for this tick (mass·px/s²); call it every tick while it should act.
   * Holds until the body's next tick. With atX/atY (world point) it also turns the body.
   */
  static applyForce(index: number, fx: number, fy: number, atX?: number, atY?: number): void;
  /** Turn for this tick (rad/s² × inertia); every tick while it should act. */
  static applyTorque(index: number, torque: number): void;
  /** One kick on the next physics step (mass·px/s); several add up. With atX/atY it also spins the body. */
  static applyImpulse(index: number, ix: number, iy: number, atX?: number, atY?: number): void;
  /** One spin kick on the next physics step. */
  static applyAngularImpulse(index: number, impulse: number): void;
  /** Set the velocity (px/s), as entity.setVelocity does, without an instance; the same velocity again sends nothing. */
  static setVelocity(index: number, vx: number, vy: number): void;
  // The rest by index (the entity's methods and this component's setters call these); nothing without a RigidBody.
  static setVx(index: number, vx: number): void;
  static setVy(index: number, vy: number): void;
  static setAngularVelocity(index: number, w: number): void;
  static addVelocity(index: number, dvx: number, dvy: number): void;
  static scaleVelocity(index: number, factor: number): void;
  static addAcceleration(index: number, ax: number, ay: number): void;
  static accelerateTowards(index: number, x: number, y: number, acc: number): void;
  static setFixedRotation(index: number, on: boolean | number): void;
  static setStatic(index: number, on: boolean | number): void;
  /** entity.isKinematic = on by index: on clears static, off makes the body dynamic. */
  static setKinematic(index: number, on: boolean | number): void;
  /** entity.moveKinematicTo(x, y, rotation) by index. */
  static moveKinematicTo(index: number, x: number, y: number, rotation?: number): void;
  static setAwake(index: number, awake?: boolean): void;
  static setActive(index: number, on: boolean | number): void;
  static setLinearDamping(index: number, damping: number): void;
  static setAngularDamping(index: number, damping: number): void;
  static setSleepThreshold(index: number, threshold: number): void;
  static setMass(index: number, mass: number): void;
  syncMassFromCollider(): boolean;
  applyForce(fx: number, fy: number, atX?: number, atY?: number): void;
  applyTorque(torque: number): void;
  applyImpulse(ix: number, iy: number, atX?: number, atY?: number): void;
  applyAngularImpulse(impulse: number): void;
  get mass(): number;
  set mass(value: number);
  get inertia(): number;
  get static(): number;
  set static(value: number | boolean);
  /** `1` for a kinematic body; setting it clears `static`, as setting `static` clears it. */
  get kinematic(): number;
  set kinematic(value: number | boolean);
}

export declare class Collider extends Component {
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    shapeType: typeof Uint8Array;
    offsetX: typeof Float32Array;
    offsetY: typeof Float32Array;
    radius: typeof Float32Array;
    width: typeof Float32Array;
    height: typeof Float32Array;
    isTrigger: typeof Uint8Array;
    collisionLayer: typeof Uint8Array;
    collisionMask: typeof Uint32Array;
    collisionGroupIndex: typeof Int32Array;
    friction: typeof Float32Array;
    restitution: typeof Float32Array;
    enableHitEvents: typeof Uint8Array;
    visualRange: typeof Float32Array;
  };
  static active: Uint8Array;
  static shapeType: Uint8Array;
  static offsetX: Float32Array;
  static offsetY: Float32Array;
  static radius: Float32Array;
  static width: Float32Array;
  static height: Float32Array;
  static isTrigger: Uint8Array;
  static collisionLayer: Uint8Array;
  static collisionMask: Uint32Array;
  static collisionGroupIndex: Int32Array;
  static friction: Float32Array;
  static restitution: Float32Array;
  static enableHitEvents: Uint8Array;
  static visualRange: Float32Array;
  /** Bounce, 0 and up (Box2D restitution). */
  get restitution(): number;
  set restitution(value: number);
  /**
   * A shape's hard-impact events (CollisionListener's `onCollisionHit`). A change on a live entity makes the body again,
   * keeping its velocity.
   */
  get enableHitEvents(): boolean;
  set enableHitEvents(value: boolean | number);
  get radius(): number;
  set radius(value: number);
  get width(): number;
  set width(value: number);
  get height(): number;
  set height(value: number);
  get collisionLayer(): number;
  set collisionLayer(value: number);
  get collisionMask(): number;
  set collisionMask(value: number);
  addLayerToMask(layer: number): void;
  removeLayerFromMask(layer: number): void;
  collidesWithLayer(layer: number): boolean;
  static makePolygon(
    index: number,
    points: ArrayLike<{ x: number; y: number } | number> | number[],
  ): boolean;
  static replacePolygons(
    index: number,
    polys: Array<ArrayLike<{ x: number; y: number } | number>>,
  ): boolean;
  static replacePolygonsFlat(
    index: number,
    vertexXY: Float32Array | ArrayLike<number>,
    vertexCounts: Uint8Array | ArrayLike<number>,
    polygonCount: number,
  ): boolean;
  static clearFixtures(index: number): void;
  /**
   * One Box2D chain on the entity's body; `xy` is local interleaved x, y and stays the caller's. Open: the first and last
   * points are ghosts; loop: every edge collides. `count` is the vertex count (half of `xy.length` when left out). False
   * on a failure, warned once per cause.
   */
  static setChain(index: number, xy: ArrayLike<number>, count?: number | null, loop?: boolean): boolean;
  static clearChain(index: number): void;
  // The setters by index (the instance's setters call these): for code that holds an index, not an entity.
  static setActive(index: number, on: boolean | number): void;
  static setShapeType(index: number, shapeType: number): void;
  static setOffsetX(index: number, x: number): void;
  static setOffsetY(index: number, y: number): void;
  static setOffset(index: number, x: number, y: number): void;
  static setRadius(index: number, radius: number): void;
  static setWidth(index: number, width: number): void;
  static setHeight(index: number, height: number): void;
  static setSize(index: number, width: number, height: number): void;
  static setCollisionLayer(index: number, layer: number): void;
  static setCollisionMask(index: number, mask: number): void;
  static setCollisionGroupIndex(index: number, group: number): void;
  static setFriction(index: number, friction: number): void;
  static setRestitution(index: number, restitution: number): void;
  static setIsTrigger(index: number, on: boolean | number): void;
  static setEnableHitEvents(index: number, on: boolean | number): void;
  static addLayerToMask(index: number, layer: number): void;
  static removeLayerFromMask(index: number, layer: number): void;
  static collidesWithLayer(index: number, layer: number): boolean;
  static fitToSprite(index: number, factor?: number): boolean;
  /**
   * The collider from the footprint the sprite's picture shows (an `isometricPrism` sheet's inferred one,
   * or a render's `meta.footprints`): one convex polygon of at most 8 vertices under the drawing. The offset becomes 0.
   * With `{ concave: true }` the exact outline as convex pieces of the body (slots of `physics.maxFixturePoolSize`;
   * with no room it keeps the convex polygon and warns with the slots it needed).
   * false, warned once, when the frame has no footprint: the collider stays as it was.
   */
  static fitToFootprint(index: number, options?: { concave?: boolean }): boolean;
  static fixtureCount: Uint16Array;
  makePolygon(points: ArrayLike<{ x: number; y: number } | number> | number[]): boolean;
  replacePolygons(polys: Array<ArrayLike<{ x: number; y: number } | number>>): boolean;
  replacePolygonsFlat(
    vertexXY: Float32Array | ArrayLike<number>,
    vertexCounts: Uint8Array | ArrayLike<number>,
    polygonCount: number,
  ): boolean;
  clearFixtures(): void;
  /** {@link Collider.setChain} on this entity. */
  setChain(xy: ArrayLike<number>, count?: number | null, loop?: boolean): boolean;
  clearChain(): void;
  get fixtureCount(): number;
  /**
   * Size to the sprite as drawn (frame × scale): a box gets width/height, a circle
   * half the smaller side; the offset follows the anchor and a flip. Polygons and
   * chains are left alone. false when there is no sprite to fit.
   */
  fitToSprite(factor?: number): boolean;
  /**
   * The collider from the footprint the sprite's picture shows ({@link Collider.fitToFootprint}): one convex polygon under
   * the drawing; `{ concave: true }`: the exact outline in convex pieces. Call after setSprite/setAnimation, the anchor and
   * the scale; again when the frame turns.
   */
  fitToFootprint(options?: { concave?: boolean }): boolean;
}

/**
 * Extra convex shapes on one entity's Box2D body.
 * Pool size is scene physics.maxFixturePoolSize (global slots, not per body).
 */
export declare class ColliderFixture {
  static readonly INVALID_INDEX: number;
  static readonly poolName: string;
  static active: Uint8Array | null;
  static entity: Uint16Array | null;
  static next: Uint16Array | null;
  static vertCount: Uint8Array | null;
  static vertexX: Float32Array | null;
  static vertexY: Float32Array | null;
  static head: Uint16Array | null;
  static revision: Uint32Array | null;
  static lastReplaceError: { code: string; entityIndex: number; polyIndex: number };
  static forEach(entityIdx: number, fn: (idx: number) => boolean | void): void;
  static headOf(entityIdx: number): number;
  static vertBase(idx: number): number;
}

export declare class MeshRenderer extends Component {
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    tint: typeof Uint32Array;
    alpha: typeof Float32Array;
    layerMask: typeof Uint16Array;
    renderVisible: typeof Uint8Array;
    renderDirty: typeof Uint8Array;
    textureId: typeof Uint16Array;
    tileMode: typeof Uint8Array;
    repeatX: typeof Uint16Array;
    repeatY: typeof Uint16Array;
    tileOffsetU: typeof Uint16Array;
    tileOffsetV: typeof Uint16Array;
    visualOutset: typeof Float32Array;
  };
  static readonly NO_TEXTURE: number;
  static active: Uint8Array;
  static tint: Uint32Array;
  static alpha: Float32Array;
  static layerMask: Uint16Array;
  static renderVisible: Uint8Array;
  static renderDirty: Uint8Array;
  static textureId: Uint16Array;
  static tileMode: Uint8Array;
  static repeatX: Uint16Array;
  static repeatY: Uint16Array;
  static tileOffsetU: Uint16Array;
  static tileOffsetV: Uint16Array;
  static visualOutset: Float32Array;
  /**
   * The mesh's setters and methods by entity index (MeshRenderer.setTint(i, v) is meshRenderer.tint = v), for
   * code that holds an index. The same work as the component's; they return nothing.
   */
  static setTint(index: number, tint: number): void;
  /** Clamped to 0-1. */
  static setAlpha(index: number, alpha: number): void;
  static setTextureId(index: number, textureId: number): void;
  /** By name; a falsy name clears it to a solid tint. */
  static setTexture(index: number, name: string | null | undefined): void;
  static setTileMode(index: number, mode: number): void;
  static setRepeatX(index: number, value: number): void;
  static setRepeatY(index: number, value: number): void;
  static setTileOffsetU(index: number, value: number): void;
  static setTileOffsetV(index: number, value: number): void;
  static setVisualOutset(index: number, value: number): void;
  static setMesh(index: number, positions: ArrayLike<number>, indices?: ArrayLike<number> | null, uvs?: ArrayLike<number> | null): void;
  static setVertices(index: number, positions: ArrayLike<number>): void;
  static setHeights(index: number, heights: ArrayLike<number>): void;
  static clearMesh(index: number): void;
  static setPlane(index: number, width: number, height: number, segX: number, segY: number): void;
  static setRope(index: number, points: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>, halfWidth: number): void;
  static setPolygon(index: number, points: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>): void;
  get tint(): number;
  set tint(value: number);
  get alpha(): number;
  set alpha(value: number);
  get textureId(): number;
  set textureId(value: number);
  get tileMode(): number;
  set tileMode(value: number);
  get repeatX(): number;
  set repeatX(value: number);
  get repeatY(): number;
  set repeatY(value: number);
  get tileOffsetU(): number;
  set tileOffsetU(value: number);
  get tileOffsetV(): number;
  set tileOffsetV(value: number);
  get visualOutset(): number;
  set visualOutset(value: number);
  setTexture(name: string | null | undefined): this;
  /** Local x,y. indices null = convex fan. uvs null = tile / stretch. */
  setMesh(
    positions: ArrayLike<number>,
    indices?: ArrayLike<number> | null,
    uvs?: ArrayLike<number> | null,
  ): this;
  /** Rewrite local positions. Count must match the current mesh. */
  setVertices(positions: ArrayLike<number>): this;
  /**
   * Height of each vertex, in screen px, on a `sunProjected` layer: the sun moves a vertex as far as it moves the point
   * that high on a ShadowCaster's sprite. After `setMesh`, one per vertex; `setMesh` without UVs drops them.
   */
  setHeights(heights: ArrayLike<number>): this;
  /** Drop the explicit mesh and fall back to collider fill. */
  clearMesh(): this;
  /**
   * Subdivided quad, local origin at the center. segX / segY are cell counts: at most 254, or 1023 when
   * renderer.maxMeshVerts passes 65535 (a 32-bit vertex arena).
   */
  setPlane(width: number, height: number, segX: number, segY: number): this;
  /** Textured strip. points is flat x,y or {x,y}[]. */
  setRope(
    points: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>,
    halfWidth: number,
  ): this;
  /** Simple outline, ear-clipped once. No holes. */
  setPolygon(points: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>): this;
}

export declare class SpriteRenderer extends Component {
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    isAnimated: typeof Uint8Array;
    spritesheetId: typeof Uint16Array;
    animationState: typeof Uint16Array;
    animationSpeed: typeof Float32Array;
    loop: typeof Uint8Array;
    animationStart: typeof Uint32Array;
    animationRate: typeof Float32Array;
    animationEndSeen: typeof Uint32Array;
    tint: typeof Uint32Array;
    baseTint: typeof Uint32Array;
    alpha: typeof Float32Array;
    scaleX: typeof Float32Array;
    scaleY: typeof Float32Array;
    boundsHalfW: typeof Float32Array;
    boundsHalfH: typeof Float32Array;
    anchorX: typeof Float32Array;
    anchorY: typeof Float32Array;
    layerMask: typeof Uint16Array;
    renderVisible: typeof Uint8Array;
    zIndex: typeof Int16Array;
    renderDirty: typeof Uint8Array;
    keyedDirty: typeof Uint8Array;
    screenX: typeof Float32Array;
    screenY: typeof Float32Array;
    inheritTransformRotation: typeof Uint8Array;
    spriteRotC: typeof Float32Array;
    spriteRotS: typeof Float32Array;
    repeatX: typeof Uint16Array;
    repeatY: typeof Uint16Array;
    tileMode: typeof Uint8Array;
    tileOffsetU: typeof Uint16Array;
    tileOffsetV: typeof Uint16Array;
    gbufFlags: typeof Uint8Array;
  };
  static active: Uint8Array;
  /**
   * 0: a still of one frame (setSprite of a texture or a one-frame animation); 1: an animation the clock plays
   * (setSpritesheet); 2: a still of a longer animation, its clock frozen on the frame setSprite asked for.
   */
  static isAnimated: Uint8Array;
  static spritesheetId: Uint16Array;
  static animationState: Uint16Array;
  static animationSpeed: Float32Array;
  static loop: Uint8Array;
  /**
   * The animation clock's start: the sim ms (30 bits) its frame 0 was shown at, its frozen frames while animationRate is 0.
   * setAnimation (another animation), setSpritesheet and a spawn restart it; a DirectionalSprite's turn keeps it.
   */
  static animationStart: Uint32Array;
  /**
   * The animation clock's rate: frames a ms, animationSpeed's rounded to an f16. setAnimationSpeed keeps it (a change of
   * 1/64 or more re-anchors the clock where the animation is); a raw animationSpeed[i] write does not.
   */
  static animationRate: Float32Array;
  /**
   * The play-once animation whose end onAnimationEnd told, as its animationStart + 1 (0: none). The logic workers write
   * it when its clock passes its last frame, drawn or not; one end a play.
   */
  static animationEndSeen: Uint32Array;
  static tint: Uint32Array;
  static baseTint: Uint32Array;
  static alpha: Float32Array;
  static scaleX: Float32Array;
  static scaleY: Float32Array;
  /** bit 0 flipX, bit 1 flipY; the flip is the sign of scaleX / scaleY. Use GameObject.flipX / flipY. */
  static flip: Uint8Array;
  static boundsHalfW: Float32Array;
  static boundsHalfH: Float32Array;
  static anchorX: Float32Array;
  static anchorY: Float32Array;
  /** Bit i = subscribed to layer id i (Layer.resolveSubscriptions). */
  static layerMask: Uint16Array;
  static renderVisible: Uint8Array;
  /** Draw order inside the layer, larger in front; 0 with ySort off is emit order. Write it as `spriteRenderer.zIndex`: the sort runs while any sprite has one. */
  static zIndex: Int16Array;
  static renderDirty: Uint8Array;
  /**
   * Non-zero when what the GPU keeps of the sprite (scale, anchor, alpha, tint, texture, tiles, animation) changed since
   * the pre-render worker last sent it: set by the setters, cleared by the pre-render worker.
   */
  static keyedDirty: Uint8Array;
  static screenX: Float32Array;
  static screenY: Float32Array;
  static inheritTransformRotation: Uint8Array;
  static spriteRotC: Float32Array;
  static spriteRotS: Float32Array;
  static repeatX: Uint16Array;
  static repeatY: Uint16Array;
  static tileMode: Uint8Array;
  static tileOffsetU: Uint16Array;
  static tileOffsetV: Uint16Array;
  get spriteRotation(): number;
  set spriteRotation(v: number);
  get repeatX(): number;
  set repeatX(value: number);
  get repeatY(): number;
  set repeatY(value: number);
  get tileMode(): number;
  set tileMode(value: number);
  get tileOffsetU(): number;
  set tileOffsetU(value: number);
  get tileOffsetV(): number;
  set tileOffsetV(value: number);
  /** The light pass's flags per sprite: normals (bits 0-1), surface 'floor' (bit 2), unshaded (bit 5). */
  static gbufFlags: Uint8Array;
  static readonly NORMALS: Readonly<{ AUTO: 0; MAP: 1; HEIGHT: 2; FLAT: 3 }>;
  /** A spawned slot's normals, surface and unshaded back to their defaults. */
  static resetGbufRow(i: number): void;
  /** How many live sprites are unshaded (spriteRenderer.unshaded): the unshaded pass runs while any is. */
  static unshadedUsers(): number;
  /** Where the light pass takes the sprite's normals from: the normal map, its height, or flat (lit as drawn). */
  get normals(): 'auto' | 'map' | 'height' | 'flat';
  set normals(v: 'auto' | 'map' | 'height' | 'flat');
  /** The height of a sprite without a height map: a card standing on its foot, or flat on the floor. */
  get surface(): 'standing' | 'floor';
  set surface(v: 'standing' | 'floor');
  /**
   * No light touches the sprite: no shading, no shadows, no night; it keeps its own colour, still sorted with
   * the entities. true or false (default; only `true` turns it on). In a scene without a sheet with maps, an unshaded
   * sheet or a shadow map it also needs `lighting.unshaded: true` (a warning says so).
   */
  get unshaded(): boolean;
  set unshaded(v: boolean);
  /** An entity's sprite methods by index (SpriteRenderer.setAlpha(i, a) is entity.setAlpha(a)): its sprite, and its Adobe clip and mesh row where it has them. */
  static markDirty(index: number): void;
  static setAlpha(index: number, alpha: number): void;
  static setTint(index: number, tint: number): void;
  static setVisible(index: number, visible: boolean): void;
  static setScale(index: number, x: number, y?: number): void;
  static setScaleX(index: number, x: number): void;
  static setScaleY(index: number, y: number): void;
  static setFlip(index: number, x: boolean, y?: boolean): void;
  static setFlipX(index: number, on: boolean): void;
  static setFlipY(index: number, on: boolean): void;
  static setTileWorld(index: number, periodX: number, periodY?: number | null, u0?: number, v0?: number): void;
  static setTileLocal(index: number, periodX: number, periodY?: number | null, u0?: number, v0?: number): void;
  static clearTile(index: number): void;
  static bakeWorldTileToLocal(index: number): void;
  static setDisplaySize(index: number, width: number, height?: number): void;
  static setAnchor(index: number, x: number, y: number): void;
  static setAnimationState(index: number, state: number): void;
  /** The animation's rate (frames per 1/60 s). */
  static setAnimationSpeed(index: number, speed: number): void;
  static setAnimationLoop(index: number, loop: boolean): void;
  static setSpritesheet(index: number, spritesheetName: string): void;
  static setAnimation(index: number, animationName: string, loop?: boolean): void;
  /** Entity i's still (entity.setSprite): a texture, an animation or a frame by its atlas name, or a sheet's animation and a frame. */
  static setSprite(index: number, spriteNameOrSheet: string, animation?: string, frameIndex?: number): void;
  /**
   * Which sprite entity i shows, by name (entity.hasSprite(), getSpritesheetName(),
   * getAnimationName(), getAnimationFrame(), isAnimation(name)): read these, not spritesheetId and animationState. No
   * allocation.
   */
  static hasSprite(index: number): boolean;
  static getSpritesheetName(index: number): string | null;
  static getAnimationName(index: number): string | null;
  /** Entity i's frame within its animation, drawn now (entity.getAnimationFrame()); -1 without a sprite or an animation. */
  static getAnimationFrame(index: number): number;
  /** Whether entity i shows the animation `name`, as getAnimationName names it (entity.isAnimation(name)). */
  static isAnimation(index: number, name: string): boolean;
  /** The component's setters by index (spriteRenderer.zIndex = v is SpriteRenderer.setZIndex(i, v)). */
  static setZIndex(index: number, zIndex: number): void;
  static setRepeatX(index: number, px: number): void;
  static setRepeatY(index: number, px: number): void;
  static setTileMode(index: number, mode: number): void;
  static setTileOffsetU(index: number, u: number): void;
  static setTileOffsetV(index: number, v: number): void;
  static setSpriteRotation(index: number, radians: number): void;
  static setNormals(index: number, normals: 'auto' | 'map' | 'height' | 'flat'): void;
  static setSurface(index: number, surface: 'standing' | 'floor'): void;
  static setUnshaded(index: number, unshaded: boolean): void;
  static getOriginalWidth(entityIndex: number): number;
  static getOriginalHeight(entityIndex: number): number;
  static updateBounds(entityIndex: number): void;
  get originalWidth(): number;
  get originalHeight(): number;
}

export interface AdobeAnimSetAssetOptions {
  playbackRate?: number;
  loop?: boolean;
  playing?: boolean;
  scaleX?: number;
  scaleY?: number;
  /**
   * Where the clip's box (all it draws over its frames) sits on the entity's point: 0 its left edge, 1 its right.
   * Left out, the clip's own 0,0 in Animate, in every clip; one set is kept for every clip.
   */
  anchorX?: number;
  /** As anchorX: 0 the box's top edge, 1 its bottom. */
  anchorY?: number;
  rotation?: number;
  alpha?: number;
  tint?: number;
  visible?: boolean;
  layerMask?: number;
}

export declare class AdobeAnimComponent extends Component {
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    assetId: typeof Uint16Array;
    clipId: typeof Uint16Array;
    playbackRate: typeof Float32Array;
    loop: typeof Uint8Array;
    playing: typeof Uint8Array;
    animationStart: typeof Uint32Array;
    animationRate: typeof Float32Array;
    animationEndSeen: typeof Uint32Array;
    scaleX: typeof Float32Array;
    scaleY: typeof Float32Array;
    anchorX: typeof Float32Array;
    anchorY: typeof Float32Array;
    rotC: typeof Float32Array;
    rotS: typeof Float32Array;
    alpha: typeof Float32Array;
    tint: typeof Uint32Array;
    layerMask: typeof Uint16Array;
    renderVisible: typeof Uint8Array;
    boundsHalfW: typeof Float32Array;
    boundsHalfH: typeof Float32Array;
    screenX: typeof Float32Array;
    screenY: typeof Float32Array;
  };
  static active: Uint8Array;
  static assetId: Uint16Array;
  static clipId: Uint16Array;
  /**
   * The clip's speed: 1 plays it at its own frame rate. Set it with setPlaybackRate or adobeAnimComponent.playbackRate,
   * which keep the frame where it is; a write to this column alone does not change how fast it plays.
   */
  static playbackRate: Float32Array;
  static loop: Uint8Array;
  /** 0 while paused (pause, gotoAndStop). A clip played once that ended stays 1. */
  static playing: Uint8Array;
  /**
   * The clip's clock start: the sim ms (30 bits) its frame 1 was shown at, its frozen frames while animationRate is 0.
   * play, setAsset and gotoAndPlay set it; pause, resume and a playback rate change move it so the frame stays.
   */
  static animationStart: Uint32Array;
  /** The clip's clock rate: frames a ms (frame rate × playbackRate, rounded to an f16), 0 while paused. */
  static animationRate: Float32Array;
  /**
   * The clip played once whose end onAnimationEnd told, as its animationStart + 1 (0: none). The logic workers write
   * it when its clock passes its last frame, drawn or not; one end a play.
   */
  static animationEndSeen: Uint32Array;
  static scaleX: Float32Array;
  static scaleY: Float32Array;
  /** bit 0 flipX, bit 1 flipY; the flip is the sign of scaleX / scaleY. Use GameObject.flipX / flipY. */
  static flip: Uint8Array;
  static anchorX: Float32Array;
  static anchorY: Float32Array;
  static rotC: Float32Array;
  static rotS: Float32Array;
  static alpha: Float32Array;
  static tint: Uint32Array;
  /** Bit i = subscribed to layer id i (Layer.resolveSubscriptions). */
  static layerMask: Uint16Array;
  static renderVisible: Uint8Array;
  static boundsHalfW: Float32Array;
  static boundsHalfH: Float32Array;
  static screenX: Float32Array;
  static screenY: Float32Array;
  static applyClipBounds(entityIndex: number): void;
  /**
   * The clip's methods by entity index (AdobeAnimComponent.play(i, clip, loop) is adobeAnimComponent.play(clip,
   * loop)), for code that holds an index. They return nothing; frameCount and currentFrame make no object.
   */
  static setAsset(index: number, assetName: string, clipName?: string | null, options?: AdobeAnimSetAssetOptions): void;
  static play(index: number, clipName: string, loop?: boolean): void;
  /** Show frame frameNum (1-based, clamped to the clip) and stop. */
  static gotoAndStop(index: number, frameNum: number): void;
  /** Play on from frame frameNum (1-based, clamped). */
  static gotoAndPlay(index: number, frameNum: number): void;
  static pause(index: number): void;
  static resume(index: number): void;
  /** Play at playbackRate times the clip's frame rate from the frame it shows (a change under 1/64 keeps the clock). */
  static setPlaybackRate(index: number, playbackRate: number): void;
  /** The clip's frames, 0 without one. */
  static frameCount(index: number): number;
  /** The 1-based frame its clock shows now (wrapped when it loops, held on the last when not); 0 without a clip. */
  static currentFrame(index: number): number;
  get assetName(): string;
  get clipName(): string;
  get frameCount(): number;
  get currentFrame(): number;
  /** The clip's speed; setting it is setPlaybackRate. */
  get playbackRate(): number;
  set playbackRate(value: number);
  get anchorX(): number;
  set anchorX(value: number);
  get anchorY(): number;
  set anchorY(value: number);
  setAsset(assetName: string, clipName?: string | null, options?: AdobeAnimSetAssetOptions): this;
  play(clipName: string, loop?: boolean): this;
  gotoAndStop(frameNum: number): this;
  gotoAndPlay(frameNum: number): this;
  pause(): this;
  resume(): this;
}

export declare class LightEmitter extends Component {
  // The setters by index (the instance's setters call these), for code that holds an index.
  static setGlow(index: number, value: number): void;
  static setGlowRadius(index: number, value: number): void;
  /** Throws on an unknown layer. */
  static setGlowLayer(index: number, name: string | null): void;
  static setOffsetX(index: number, value: number): void;
  static setDirection(index: number, angle: number): void;
  static setConeAngle(index: number, angle: number): void;
  static setConeSoftness(index: number, value: number): void;
  static setTilt(index: number, angle: number): void;
  static setFollowFlip(index: number, on: number | boolean): void;
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    color: typeof Uint32Array;
    radius: typeof Float32Array;
    brightness: typeof Float32Array;
    elevation: typeof Float32Array;
    glow: typeof Float32Array;
    glowOffsetY: typeof Float32Array;
    glowLayerId: typeof Uint8Array;
    offsetX: typeof Float32Array;
    offsetY: typeof Float32Array;
    castShadows: typeof Uint8Array;
    shadowRange: typeof Float32Array;
    dirC: typeof Float32Array;
    dirS: typeof Float32Array;
    coneHalf: typeof Float32Array;
    coneSoftness: typeof Float32Array;
    coneCos: typeof Float32Array;
    coneInvSpan: typeof Float32Array;
    followFlip: typeof Uint8Array;
    glowRadius: typeof Float32Array;
    tilt: typeof Float32Array;
    tiltC: typeof Float32Array;
    floorCos: typeof Float32Array;
  };
  static active: Uint8Array;
  /** 0xRRGGBB. */
  static color: Uint32Array;
  /**
   * How far the light reaches, in px. Its falloff is I / (I + d²) with I = (radius / 10)², measured on the floor
   * (`config.camera.floorScaleY`), times (1 - (d / radius)⁴)²: full at its centre, nothing at the radius and past it.
   */
  static radius: Float32Array;
  /**
   * Times the colour and the glow. 1 by default. Under 1 its layer shadows are that much lighter too:
   * a light at 0.5 casts shadows of half the darkness.
   */
  static brightness: Float32Array;
  /**
   * The source's height above the floor, in px. Widens and flattens the pool without moving it or changing its
   * reach: falloff I / (I + h² + d²). 0 = a light on the floor. With shadows on it is also the height the lamp casts from
   * (a car under a lamp at 150 px casts a short shadow, under one at 40 px a long one). The source is at elevation plus
   * its entity's Transform.z, so a lamp at 0 on the floor casts none and one on an entity off the floor does.
   */
  static elevation: Float32Array;
  /**
   * The halo's alpha; 0 (the default) draws none. With lighting.lightGlow 'sorted' the halo is drawn right after its
   * entity's sprite (over it, under what stands in front) and unshaded: the night does not darken it.
   */
  static glow: Float32Array;
  /** The halo's radius in px; 0 (the default) is about 0.14 of the light's radius. */
  static glowRadius: Float32Array;
  /** Screen px from the light to its halo; negative is up (put the halo on the bulb). */
  static glowOffsetY: Float32Array;
  /** The halo's layer id; 0 = the entity's layers. Set it by name with `glowLayer`. */
  static glowLayerId: Uint8Array;
  /** Local px from the entity's centre; the entity's rotation turns them. Pool, glow, shadows and culling follow. */
  static offsetX: Float32Array;
  static offsetY: Float32Array;
  /**
   * 1 (the default) casts point shadows: layer shadows, and with lighting.walls it is stopped by walls. 0 lights the
   * scene and casts nothing, and no wall stops it, which costs less.
   */
  static castShadows: Uint8Array;
  /**
   * How far its shadows reach, in px; 0 (the default) is its radius: the walls that stop it with lighting.walls (the light
   * finds them itself: no Collider.visualRange to set, unless its entity has a visualRange (it reads its neighbours),
   * whose list stays what that visualRange gives; the light's walls are then within it), and the span of its tile in the
   * lamps' map: past it the lamp lights without shadows, which fade out over the last fifth. A shorter reach costs less.
   */
  static shadowRange: Float32Array;
  /** The cone's direction as cosine and sine, relative to the entity (1, 0 by default). Set it with `direction`. */
  static dirC: Float32Array;
  static dirS: Float32Array;
  /** Half the cone's aperture, radians (π: no cone). Set it with `coneAngle`. */
  static coneHalf: Float32Array;
  /** 0..1, the share of the half aperture that fades. */
  static coneSoftness: Float32Array;
  /** cos(coneHalf), or -2 without a cone: what the frame compares against. Written by the setters. */
  static coneCos: Float32Array;
  /** 1 / the soft edge's width in cosine. Written by the setters. */
  static coneInvSpan: Float32Array;
  /** 1: offsetX and the direction mirror with the entity's flipX. */
  static followFlip: Uint8Array;
  /** Radians a cone leans down from level (negative: up). Set it with `tilt` or {@link LightEmitter.setTilt}. */
  static tilt: Float32Array;
  /** The tilt's cosine. Written by the setters. */
  static tiltC: Float32Array;
  /** The cosine of half the wedge on the floor the cone stands in, -2 for all around. Written by the setters. */
  static floorCos: Float32Array;
  /** The halo's alpha, at least 0. */
  get glow(): number;
  set glow(value: number);
  /**
   * The halo's radius in px as it shows (a compact glow that falls to under 1 % there), at least 0; 0 (the default)
   * sizes it from the light, about 0.14 of its radius (a spark's big soft flash), so give a lamp that lights a whole
   * street a small one here.
   */
  get glowRadius(): number;
  set glowRadius(value: number);
  /** The layer the halo is drawn on, by name; null follows the entity's layers. */
  get glowLayer(): string | null;
  set glowLayer(name: string | null);
  /** Local px ahead of the entity, as written (a mirrored followFlip light reads back what was set). */
  get offsetX(): number;
  set offsetX(value: number);
  /**
   * Radians, where a cone points relative to the entity's facing (0, the default: where it faces). The entity's rotation
   * turns it, as it turns the offset; measured on the floor.
   */
  get direction(): number;
  set direction(angle: number);
  /**
   * Radians a cone leans down from level: 0 (the default) level, as a headlight or a hand's flashlight; π/2 straight down, a
   * ceiling lamp's pool; negative up. The cone opens in 3D from the source, its `elevation` above the floor: a level one
   * meets the floor ahead of it, at elevation / tan(coneAngle / 2).
   */
  get tilt(): number;
  set tilt(angle: number);
  /** Radians, the cone's whole aperture; 2π (the default) is a point light, the same light it always was. */
  get coneAngle(): number;
  set coneAngle(angle: number);
  /** 0..1: 0 (the default) a hard edge, 1 a cone that fades from its axis to its edge. */
  get coneSoftness(): number;
  set coneSoftness(value: number);
  /**
   * 0 (the default) leaves the light alone when the entity's flipX changes (a car whose flip is art); 1 mirrors its offsetX
   * and direction with it (a flashlight in a platformer hero's hand).
   */
  get followFlip(): number;
  set followFlip(on: number | boolean);
}

/** Where a DirectionalSprite's facing comes from each frame. */
export declare const FACING_FROM: Readonly<{ MANUAL: 0; VELOCITY: 1; ROTATION: 2 }>;
/** The eight direction names a sheet's `directions` may use, every 45° from east (y down: `down` is 90°). */
export declare const DIRECTION_NAMES: readonly ['right', 'downRight', 'down', 'downLeft', 'left', 'upLeft', 'up', 'upRight'];

/**
 * A sprite drawn from several directions. Say where the entity looks (`facing`, or `facingFrom` 'velocity' /
 * 'rotation') and play a directionless animation (`setAnimation('walk')`): it draws the animation of the direction nearest
 * the facing, from the sheet's `directions`, keeping the frame of the cycle when the direction changes. The sprite does not
 * turn. `setAnimation` with a plain animation of the sheet ('walk_left') shows it as it is until the next directionless one.
 * Brings a SpriteRenderer.
 */
export declare class DirectionalSprite extends Component {
  // The setters by index (the instance's setters call these), for code that holds an index.
  static setFacing(index: number, radians: number): void;
  /** Throws on anything else. */
  static setFacingFrom(index: number, source: 'manual' | 'velocity' | 'rotation' | number): void;
  static setTurnMargin(index: number, radians: number): void;
  static lookAt(index: number, x: number, y: number): void;
  static readonly requires: readonly [typeof SpriteRenderer];
  static facing: Float32Array;
  static facingFrom: Uint8Array;
  static directionIndex: Uint16Array;
  /** Where it looks, in world radians like `rotation` (π/2 is south). Written by the engine with 'velocity' or 'rotation'. */
  get facing(): number;
  set facing(radians: number);
  /** 'manual' (default), 'velocity' (where it moves; still, the last facing) or 'rotation'. */
  get facingFrom(): 'manual' | 'velocity' | 'rotation';
  set facingFrom(source: 'manual' | 'velocity' | 'rotation' | number);
  /** Radians past a border before the direction changes; default a tenth of the step (9° with four directions). */
  get turnMargin(): number;
  set turnMargin(radians: number);
  /** The direction drawn, as the sheet names it ('left', 'downRight', '12'); null before the first. */
  readonly direction: string | null;
  /** The direction drawn as world radians (π/2 south), where its picture points on the screen; NaN before the first. */
  readonly directionAngle: number;
  /** The direction drawn as an index into `directions`; 65535 before the first. */
  readonly directionIndex: number;
  /** The sheet's directions, from east, clockwise on the screen. */
  readonly directions: string[];
  /** Face a point of the world. */
  lookAt(x: number, y: number): void;
}

/**
 * How an entity casts, for the sun and for the lamps apart (ShadowCaster.sunKind and .lampKind). AUTO, what a
 * spawn sets, is its sheet's way: a picture of one view casts its card, a render with a height map (8 directions or more)
 * its solid, unless its json says `meta.shadowCast.sun: 'sprite'` (then the sun casts its card). LATHE is the round volume
 * its picture implies (setLathe). BOX and HULL are a volume's (setBox, addLevel, setHull), WALL a wall's (setWall).
 */
export declare const CAST_KIND: Readonly<{ AUTO: 0; SPRITE: 1; HEIGHT_MAP: 2; BOX: 3; HULL: 4; WALL: 5; NONE: 6; LATHE: 7 }>;

/**
 * The values of the column ShadowCaster.view, two bits a light kind: `view & 3` the sun's, `(view >> 2) & 3` the lamps'.
 * FROM_LIGHT is setSprite's `view: 'fromLight'` (the side that light sees), FROM_CAMERA `'fromCamera'` (the side drawn),
 * AUTO, what a spawn sets, `'auto'`.
 */
export declare const CAST_VIEW: Readonly<{ AUTO: 0; FROM_LIGHT: 1; FROM_CAMERA: 2 }>;

/** What {@link ShadowCaster.type} reads. */
export type ShadowCastType = 'sprite' | 'heightMap' | 'lathe' | 'box' | 'hull' | 'wall' | 'none';

/** Options of `shadowCaster.setLathe`. */
export interface ShadowCasterLatheOptions {
  /**
   * Cut the lathe by the picture's alpha as the camera sees it, so light comes through a crown's holes. Default false:
   * the full lathe. The entity's, whichever light kind's setLathe said it last.
   */
  alphaCut?: boolean;
}

/** Options of `shadowCaster.setSprite`. */
/** A ShadowCaster's calls for one light kind, by index (ShadowCaster.sun, ShadowCaster.lamps). */
export interface ShadowCasterLightSideByIndex {
  setSprite(index: number, options?: ShadowCasterSpriteOptions): void;
  setHeightMap(index: number): void;
  setLathe(index: number, options?: ShadowCasterLatheOptions): void;
  clear(index: number): void;
  setBox(index: number, width: number, depth: number, height: number, options?: { offsetX?: number; offsetY?: number; topScale?: number; floorScaleY?: number }): void;
  addLevel(index: number, outline: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>, bottom: number, top: number, topOutline?: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>, options?: { floorScaleY?: number }): void;
  addBox(index: number, width: number, depth: number, bottom: number, top: number, options?: { offsetX?: number; offsetY?: number; topScale?: number; floorScaleY?: number }): void;
  setHull(index: number, points: ArrayLike<number> | ReadonlyArray<{ x: number; y: number; z: number }>, options?: { floorScaleY?: number }): void;
  setWall(index: number): void;
}

export interface ShadowCasterSpriteOptions {
  /**
   * 'light' (the default): the card faces each light. 'fixed': it stands along the object through its anchor and shows the
   * object face on, for every light: a fence, a wall. One value for the entity, kept until set again. A character of
   * layers (.lpc, Adobe Animate) throws on 'fixed': its layers' card faces each light.
   */
  orient?: 'light' | 'fixed';
  /**
   * Another frame of the atlas as the silhouette (was setTexture): a tree whose branches are decorations casts its whole
   * silhouette while its trunk stays the sprite. A character of layers (.lpc, Adobe Animate) throws: its layers are its
   * silhouette.
   */
  frame?: string;
  /** With `frame`: its scale (0 or left out: the sprite's). */
  scaleX?: number;
  /** With `frame`: see scaleX. */
  scaleY?: number;
  /**
   * With `frame`, that frame's own anchor, 0 to 1 of it (left out: the sprite's), as setTexture took it. Without one, how far
   * the card's foot moves from where it stands (its base; with a sprite anchorY other than 1, the anchor), in fractions of
   * the sprite, the card staying under its picture (was anchorOffsetX): a rare case, since the base is measured from the
   * frame, `baseRadius` corrects it and the sprite's anchor says where it stands. Without a frame a character of layers
   * (.lpc, Adobe Animate) throws, anchorX or anchorY: its card stands on its feet (a frame's tilt lays it down), and no
   * anchor moves it.
   */
  anchorX?: number;
  /** See anchorX (was anchorOffsetY without a frame). */
  anchorY?: number;
  /** The card's height, times (default 1; 0: no shadow). Was heightMultiplier; in 3D the height comes from the camera. */
  heightScale?: number;
  /**
   * Which of its views the card casts, for a caster drawn from several sides (a DirectionalSprite, a .lpc character of
   * layers); a sprite with one view has nothing to choose. 'fromLight': the side that faces this light (a lamp to its side
   * casts the profile). 'fromCamera': the side drawn on the screen. 'auto' (the default): 'fromLight', except a .lpc frame
   * that says `"shadow": { "view": "fromCamera" }` (a body lying on the floor, whose other directions are other drawings).
   * Set for every light, or per light kind through `.sun` and `.lamps`; left out, 'auto'. A character of layers takes it.
   */
  view?: 'auto' | 'fromLight' | 'fromCamera';
}

/** One kind of light's setters, `shadowCaster.sun` or `shadowCaster.lamps`: each writes that kind alone. */
export interface ShadowCasterLightSide {
  /** Its card for this kind of light: standing on its base, the frame that light sees. */
  setSprite(options?: ShadowCasterSpriteOptions): ShadowCaster;
  /**
   * Its solid for this kind of light: each pixel where it is in 3D (needs the sheet's heightMap). A character of layers
   * (.lpc, Adobe Animate) throws: no layer carries heights.
   */
  setHeightMap(): ShadowCaster;
  /** Its lathe for this kind of light (as ShadowCaster's setLathe). A character of layers throws. */
  setLathe(options?: ShadowCasterLatheOptions): ShadowCaster;
  /** No shadow from this kind of light. */
  clear(): ShadowCaster;
  /** `sun.setBox`: a volume for the sun alone (as ShadowCaster.setBox). The lamps have no volume of their own: it warns. */
  setBox(
    width: number,
    depth: number,
    height: number,
    options?: { offsetX?: number; offsetY?: number; topScale?: number; floorScaleY?: number },
  ): ShadowCaster;
  /** `sun.addLevel`: as ShadowCaster.addLevel, for the sun alone. */
  addLevel(
    outline: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>,
    bottom: number,
    top: number,
    topOutline?: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>,
    options?: { floorScaleY?: number },
  ): ShadowCaster;
  /** `sun.addBox`: as ShadowCaster.addBox, for the sun alone. */
  addBox(
    width: number,
    depth: number,
    bottom: number,
    top: number,
    options?: { offsetX?: number; offsetY?: number; topScale?: number; floorScaleY?: number },
  ): ShadowCaster;
  /** `sun.setHull`: as ShadowCaster.setHull, for the sun alone. */
  setHull(points: ArrayLike<number> | ReadonlyArray<{ x: number; y: number; z: number }>, options?: { floorScaleY?: number }): ShadowCaster;
  /**
   * `lamps.setWall`: a wall for the lamps and headlights alone, the sun's shadow kept (as ShadowCaster.setWall, in a
   * scene with lighting.walls). The sun casts no wall: `sun.setWall` warns.
   */
  setWall(): ShadowCaster;
}

/**
 * Casts the entity's shadow from the sun and from the lamps that cast (LightEmitter.castShadows), each light its own way
 * ({@link CAST_KIND}): by default its sheet's (CAST_KIND.AUTO), else what the setters say for every light, or for the sun or the
 * lamps alone (`sun`, `lamps`); the last setter wins. A DirectionalSprite casts the frame each light sees, and a lamp is
 * not shaded by its own entity, into the sun's and the lamps' shadow maps (lighting.shadows). A character of layers (a
 * class with LpcAnimComponent or AdobeAnimComponent) casts its layers' card: it takes clear() (sun., lamps.), opacity,
 * setSprite({ heightScale }) and baseRadius; setHeightMap(), setLathe(), setSprite({ frame }), setSprite({ orient:
 * 'fixed' }) and setSprite({ anchorX, anchorY }) without a frame throw at the call.
 */
export declare class ShadowCaster extends Component {
  // Everything the instance's methods do, by index (they call these), for code that holds an index.
  /** One light kind by index: `ShadowCaster.lamps.setWall(i)`, `ShadowCaster.sun.setBox(i, ...)`. */
  static readonly sun: ShadowCasterLightSideByIndex;
  static readonly lamps: ShadowCasterLightSideByIndex;
  static setSprite(index: number, options?: ShadowCasterSpriteOptions): void;
  static setHeightMap(index: number): void;
  static setLathe(index: number, options?: ShadowCasterLatheOptions): void;
  static setBox(index: number, width: number, depth: number, height: number, options?: { offsetX?: number; offsetY?: number; topScale?: number; floorScaleY?: number }): void;
  static addLevel(index: number, outline: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>, bottom: number, top: number, topOutline?: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>, options?: { floorScaleY?: number }): void;
  /** A box added to entity `index`'s volume (shadowCaster.addBox, by index). */
  static addBox(index: number, width: number, depth: number, bottom: number, top: number, options?: { offsetX?: number; offsetY?: number; topScale?: number; floorScaleY?: number }): void;
  static setHull(index: number, points: ArrayLike<number> | ReadonlyArray<{ x: number; y: number; z: number }>, options?: { floorScaleY?: number }): void;
  static setWall(index: number): void;
  static clear(index: number): void;
  static setOpacity(index: number, value: number): void;
  static setBaseRadius(index: number, value: number): void;
  /** Entity `index`'s footLength (whole px 0 to 15). */
  static setFootLength(index: number, value: number): void;
  static setSelfShadow(index: number, value: boolean | 'auto' | 'off' | null): void;
  /** Its card for every light: standing on its base, the frame each light sees (`orient: 'fixed'`: along the object). */
  setSprite(options?: ShadowCasterSpriteOptions): this;
  /**
   * Its solid for every light: each pixel where it is in 3D (needs the sheet's heightMap). A character of layers (.lpc,
   * Adobe Animate) throws: no layer carries heights.
   */
  setHeightMap(): this;
  /**
   * Its lathe for every light: the round volume its picture implies, each row of the frame's silhouette turned about the
   * vertical axis (a tree's crown, a lamp's head, an umbrella), cast instead of the card, right from any light's height
   * and direction (the disc under a tree at noon). The frame is the one its card would cast: setSprite({ frame }) before
   * it gives one of its own. The sprite itself draws and takes light as it does without a lathe. A character of layers (.lpc, Adobe Animate)
   * throws: its parts move apart.
   */
  setLathe(options?: ShadowCasterLatheOptions): this;
  /** No shadow from any light. */
  clear(): this;
  /** The setters for the sun alone. */
  readonly sun: ShadowCasterLightSide;
  /** The setters for the lamps (and headlights) alone. */
  readonly lamps: ShadowCasterLightSide;
  /**
   * How much light it takes out, 0 to 1 (1 at spawn), in the sun's and the lamps' shadow maps (a character of layers'
   * card too); a wall under 1 lets `1 - opacity` of what it stops through.
   */
  get opacity(): number;
  set opacity(value: number);
  /**
   * What it casts for the sun, as set; with nothing set (CAST_KIND.AUTO) what its sheet casts: 'heightMap' for a render
   * that casts its solid, else 'sprite'. Read only.
   */
  readonly type: ShadowCastType;
  /**
   * A box, for every light: a volume in the entity's frame (it moves and turns with the entity), on the scene's
   * volumeShadows layer and in the shadow maps. Replaces the volume. `width` along x (the way the entity looks), `depth`
   * across it, both on the floor; `height` in screen px, as a sprite's. `offsetX` and `offsetY` are its centre;
   * `topScale` shrinks the roof about it, from 0 up (0: a pyramid); `floorScaleY` is how tall the floor is drawn against its
   * width (config.camera's by default). The scene keeps room for volumes with `config.lighting.maxVolumes` (without it,
   * this warns once and changes nothing). A value that is not finite warns and leaves the volume as it was.
   */
  setBox(
    width: number,
    depth: number,
    height: number,
    options?: { offsetX?: number; offsetY?: number; topScale?: number; floorScaleY?: number },
  ): this;
  /**
   * One more level on what the volume has: a body, a cabin on it, a tank on a roof. The outline need not be convex.
   * `topOutline`, as many corners, makes its top another shape: one that closes on a point is a pyramid, on a line a gabled
   * roof; one that crosses itself is refused. A level the arena has no room for warns and leaves the volume as it was.
   */
  addLevel(
    outline: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>,
    bottom: number,
    top: number,
    topOutline?: ArrayLike<number> | ReadonlyArray<{ x: number; y: number }>,
    options?: { floorScaleY?: number },
  ): this;
  /**
   * A box added to what the volume has, from `bottom` up to `top` (screen px): a tower on a house, a chimney, a
   * second wing (`bottom` 0). setBox's options; setBox replaces the volume, addBox keeps it. A box the arena has no room
   * for, or a top at or under its bottom, warns and leaves the volume as it was.
   */
  addBox(
    width: number,
    depth: number,
    bottom: number,
    top: number,
    options?: { offsetX?: number; offsetY?: number; topScale?: number; floorScaleY?: number },
  ): this;
  /**
   * The convex volume around points (flat x, y, z or objects, z the height), for every light: a house from an editor. Runs
   * once, when called. Replaces the volume. At most 4 096 points, all finite. Convex: it fills an L, so give such boxes an
   * addBox each.
   */
  setHull(points: ArrayLike<number> | ReadonlyArray<{ x: number; y: number; z: number }>, options?: { floorScaleY?: number }): this;
  /**
   * In a scene with config.lighting.walls (any camera), a wall that stops lamps and headlights at the entity's
   * Collider's outline, as tall as the world; the entity needs a Collider. Behind it a light keeps a third of its
   * strength, and `opacity` under 1 lets `1 - opacity` of the rest through. Its own sprite is lit whole where a light
   * reaches its edge (or, with lighting.wallDepth, the first wallDepth px inside it). The sun casts nothing from it
   * (`lamps.setWall` keeps the sun's shadow). A scene without walls warns once and changes nothing.
   */
  setWall(): this;
  /**
   * Whether the object shades itself: true, false or 'auto' (the default: a render with a footprint does, one view does
   * not), read by the self-shadow (lighting.selfShadow).
   */
  get selfShadow(): boolean | 'auto';
  set selfShadow(value: boolean | 'auto' | 'on' | 'off' | null);
  /**
   * The base's radius in px, correcting the one measured from the frame (a sheet's or a loose texture's); 0 (the default)
   * keeps the measured base. The card stands that far from the base's centre towards each light: the centre one radius
   * above the lowest opaque row at the sprite's default anchorY of 1, else at the anchor. On a character of layers, a round base about its feet: the card stands that
   * far towards each light.
   */
  baseRadius: number;
  /**
   * A character of layers' foot length, whole px of its frames (0 to 15, rounded and clamped; 0 at spawn): the
   * bottom rows of its layers lie on the floor where they are drawn before its card stands, so the shadow starts under
   * both feet. A grounded pose (a fall, a body lying) is not changed.
   */
  footLength: number;
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    heightMultiplier: typeof Float32Array;
    anchorOffsetX: typeof Float32Array;
    anchorOffsetY: typeof Float32Array;
    textureId: typeof Uint32Array;
    textureScaleX: typeof Float32Array;
    textureScaleY: typeof Float32Array;
    textureAnchorX: typeof Float32Array;
    textureAnchorY: typeof Float32Array;
    sunKind: typeof Uint8Array;
    lampKind: typeof Uint8Array;
    orient: typeof Uint8Array;
    opacity: typeof Float32Array;
    baseRadius: typeof Float32Array;
    selfShadow: typeof Uint8Array;
    latheAlphaCut: typeof Uint8Array;
    view: typeof Uint8Array;
  };
  static active: Uint8Array;
  /** CAST_KIND for the sun (0, AUTO, at spawn). */
  static sunKind: Uint8Array;
  /** CAST_KIND for the lamps (0, AUTO, at spawn). */
  static lampKind: Uint8Array;
  /** The card's orientation: 0 facing the light, 1 along the object (`orient: 'fixed'`). */
  static orient: Uint8Array;
  /** setSprite's view, a {@link CAST_VIEW} a light kind: bits 0-1 the sun's, 2-3 the lamps'; 0 (AUTO, both) at spawn. */
  static view: Uint8Array;
  /** 0 to 1, the light it takes out; 1 at spawn. */
  static opacity: Float32Array;
  static shadowCount: number;
}

export declare class FlashComponent extends Component {
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    lifespan: typeof Float32Array;
    currentLife: typeof Float32Array;
    initialRadius: typeof Float32Array;
    initialGlow: typeof Float32Array;
  };
  static active: Uint8Array;
  static lifespan: Float32Array;
  static currentLife: Float32Array;
  static initialRadius: Float32Array;
  static initialGlow: Float32Array;
}

/** Marker: enables `onScreenEnter` / `onScreenExit` on the entity class. No SoA schema. */
export declare class CameraInOutListener extends Component {}

/** Marker: enables collision callbacks on the entity class. No SoA schema. */
export declare class CollisionListener extends Component {}

/** Marker: enables `onJointBreak` on the entity class. No SoA schema. */
export declare class JointBreakListener extends Component {}

/** Marker: enables main-thread mouse grab on the entity class. No SoA schema. */
export declare class Grab extends Component {}

/**
 * Which player drives an entity, and what that player presses. Said in the spawn, `Sheep.spawn({ playerId, x, y })`, and read in
 * tick(): `this.playerInput.keyboard.d`. On a page alone the player is 0, and its keyboard this computer's. In a scene played over
 * the network the host reads every player's, and on the page of the player who drives it the entity runs its tick() too, at once
 * (config.network.predictOnClient; not one with a RigidBody). What that tick spawns, despawns or says to the network there is left
 * to the host's, which does the same; before it writes what is of everybody (a door, the ground, another's health) it asks
 * Network.isHost.
 */
export declare class PlayerInput extends Component {
  static readonly ARRAY_SCHEMA: { playerId: typeof Int8Array };
  /** By entity: 0 to 63, as {@link Network.playerIds}; -1, nobody. */
  static playerId: Int8Array;
  /** Who drives it. Write it on the host to give it to another (a car somebody gets into); -1, nobody. */
  get playerId(): number;
  set playerId(value: number);
  /** That player's keyboard: `keyboard.w`, `keyboard.isPressed(' ')`. */
  get keyboard(): typeof Keyboard;
  /** That player's mouse: x and y in the world, wherever its own camera looks. */
  get mouse(): typeof Mouse;
  get gamepad(): typeof Gamepad;
}

export declare class BulletComponent extends Component {
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    startX: typeof Float32Array;
    startY: typeof Float32Array;
    x: typeof Float32Array;
    y: typeof Float32Array;
    prevX: typeof Float32Array;
    prevY: typeof Float32Array;
    vx: typeof Float32Array;
    vy: typeof Float32Array;
    speed: typeof Float32Array;
    bulletRotC: typeof Float32Array;
    bulletRotS: typeof Float32Array;
    damage: typeof Float32Array;
    ownerId: typeof Uint16Array | typeof Uint32Array;
    ownerLife: typeof Uint16Array;
    shooterEntityType: typeof Uint8Array;
    generation: typeof Uint32Array;
    reach: typeof Float32Array;
    despawnAsked: typeof Uint8Array;
    hits: typeof Uint32Array;
    pierce: typeof Uint16Array;
    through: { type: typeof Uint32Array; length: 8 };
  };
  static active: Uint8Array;
  static startX: Float32Array;
  static startY: Float32Array;
  static x: Float32Array;
  static y: Float32Array;
  static prevX: Float32Array;
  static prevY: Float32Array;
  static vx: Float32Array;
  static vy: Float32Array;
  /** |v| at spawn; a straight bullet never changes it. */
  static speed: Float32Array;
  /** Facing of the velocity (cos, sin). */
  static bulletRotC: Float32Array;
  static bulletRotS: Float32Array;
  static damage: Float32Array;
  /** The shooter's entity index (a Uint32Array when entity ids are 32-bit). */
  static ownerId: Uint16Array | Uint32Array;
  /** The shooter's life at the shot (Transform.life's low 16 bits). */
  static ownerLife: Uint16Array;
  static shooterEntityType: Uint8Array;
  /** The slot's count of bullets, bumped at each spawn: the GPU's table of ends names a bullet by it. */
  static generation: Uint32Array;
  /** How far it flies when it hits nothing, px: its speed times its lifespan. */
  static reach: Float32Array;
  /** BulletPool.despawn from a thread that is not the misc worker: that worker ends it at its next tick. */
  static despawnAsked: Uint8Array;
  /** The collision layers it hits, a bit each. */
  static hits: Uint32Array;
  /** How many it can still go through, in the low byte, 0x100 once it has gone through one, 0x200 while it waits to hit. */
  static pierce: Uint16Array;
  /** Whom it has gone through, eight values a bullet: the tick's own. */
  static through: Uint32Array;
  static bulletCount: number;
}

// Every engine component's per-entity fields, from its ARRAY_SCHEMA (ComponentFields).
export interface FSM extends ComponentFields<(typeof FSM)['ARRAY_SCHEMA']> {}
export interface Transform extends ComponentFields<(typeof Transform)['ARRAY_SCHEMA']> {}
export interface RigidBody extends ComponentFields<(typeof RigidBody)['ARRAY_SCHEMA']> {}
export interface Collider extends ComponentFields<Omit<(typeof Collider)['ARRAY_SCHEMA'], 'enableHitEvents'>> {}
export interface MeshRenderer extends ComponentFields<(typeof MeshRenderer)['ARRAY_SCHEMA']> {}
export interface SpriteRenderer extends ComponentFields<(typeof SpriteRenderer)['ARRAY_SCHEMA']> {}
export interface AdobeAnimComponent extends ComponentFields<(typeof AdobeAnimComponent)['ARRAY_SCHEMA']> {}

/** A direction of a .lpc character: a name or its index (0 up, 1 left, 2 down, 3 right). */
export type LpcDirection = 'up' | 'left' | 'down' | 'right';

/**
 * A character from the character generator (a .lpc file) on an entity, playing an action in one of four
 * directions. The entity's position is the action's ground point. Another action starts at its first frame.
 * It faces as a DirectionalSprite does (`facing`, `lookAt`, `facingFrom`, `turnMargin`) and draws the
 * nearest of its four directions; a turn keeps the action's phase. A class lists it or DirectionalSprite, not both.
 */
export declare class LpcAnimComponent extends Component {
  static readonly ARRAY_SCHEMA: {
    active: typeof Uint8Array;
    assetId: typeof Uint16Array;
    clipId: typeof Uint16Array;
    actionId: typeof Uint16Array;
    playbackRate: typeof Float32Array;
    loop: typeof Uint8Array;
    playing: typeof Uint8Array;
    animationStart: typeof Uint32Array;
    animationRate: typeof Float32Array;
    animationEndSeen: typeof Uint32Array;
    eventStart: typeof Uint32Array;
    eventUnits: typeof Uint32Array;
    scaleX: typeof Float32Array;
    scaleY: typeof Float32Array;
    anchorX: typeof Float32Array;
    anchorY: typeof Float32Array;
    rotC: typeof Float32Array;
    rotS: typeof Float32Array;
    alpha: typeof Float32Array;
    tint: typeof Uint32Array;
    layerMask: typeof Uint16Array;
    renderVisible: typeof Uint8Array;
    boundsHalfW: typeof Float32Array;
    boundsHalfH: typeof Float32Array;
    screenX: typeof Float32Array;
    screenY: typeof Float32Array;
    flip: typeof Uint8Array;
    facing: typeof Float32Array;
    facingFrom: typeof Uint8Array;
    aimX: typeof Float32Array;
    aimY: typeof Float32Array;
    turnMargin: typeof Float32Array;
    directionIndex: typeof Uint16Array;
    notified: typeof Uint16Array;
    lastX: typeof Float32Array;
    lastY: typeof Float32Array;
    eventNext: typeof Uint32Array;
  };
  static applyClipBounds(i: number): void;
  /** Entity i shows character `assetName` playing `action` from its first frame, facing the camera (south). */
  static setAsset(i: number, assetName: string, action: string, options?: {
    playbackRate?: number; loop?: boolean; playing?: boolean; scaleX?: number; scaleY?: number; rotation?: number;
    alpha?: number; tint?: number; layerMask?: number; visible?: boolean;
  }): void;
  /** Entity i plays `action` in the direction it faces (another action from its first frame; the one it plays goes on). */
  static play(i: number, action: string, loop?: boolean): void;
  // The setters by index (the instance's setters call these), as DirectionalSprite's.
  static setFacing(i: number, radians: number): void;
  /** Throws on anything else. */
  static setFacingFrom(i: number, source: 'manual' | 'velocity' | 'rotation' | number): void;
  static setTurnMargin(i: number, radians: number): void;
  static lookAt(i: number, x: number, y: number): void;
  /** Entity i's drawn direction by name; null without a character. */
  static directionName(i: number): LpcDirection | null;
  static pause(i: number): void;
  static resume(i: number): void;
  static setPlaybackRate(i: number, playbackRate: number): void;
  static frameCount(i: number): number;
  static currentFrame(i: number): number;
  /** The current frame's named point relative to the entity, through scale, flips and rotations; false without it. */
  static getAnimationPoint(i: number, name: string, out: number[] | Float32Array | Float64Array): boolean;
  readonly assetName: string;
  readonly action: string;
  /** The direction drawn; null without a character. Read-only: write `facing`. */
  readonly direction: LpcDirection | null;
  /** Where it looks, in world radians like `rotation` (π/2 is south). Written by the engine with 'velocity' or 'rotation'. */
  get facing(): number;
  set facing(radians: number);
  /** 'manual' (default), 'velocity' (where it moves; still, the last facing) or 'rotation'. */
  get facingFrom(): 'manual' | 'velocity' | 'rotation';
  set facingFrom(source: 'manual' | 'velocity' | 'rotation' | number);
  /** Radians past a border before the direction changes; default a tenth of a quarter turn (9°). */
  get turnMargin(): number;
  set turnMargin(radians: number);
  /** Face a point of the world. */
  lookAt(x: number, y: number): void;
  readonly frameCount: number;
  readonly currentFrame: number;
  playbackRate: number;
  rotation: number;
  setAsset(assetName: string, action: string, options?: Parameters<typeof LpcAnimComponent.setAsset>[3]): this;
  play(action: string, loop?: boolean): this;
  pause(): this;
  resume(): this;
  getAnimationPoint(name: string, out: number[] | Float32Array | Float64Array): boolean;
}
/** LpcAnimComponent's schema fields as instance fields, but facingFrom (its accessor reads a name). */
export interface LpcAnimComponent extends ComponentFields<Omit<(typeof LpcAnimComponent)['ARRAY_SCHEMA'], 'facingFrom'>> {}
export interface LightEmitter extends ComponentFields<(typeof LightEmitter)['ARRAY_SCHEMA']> {}
/** ShadowCaster's schema fields as instance fields, but the silhouette's columns (setSprite writes them) and its accessors. */
export interface ShadowCaster
  extends ComponentFields<
    Omit<
      (typeof ShadowCaster)['ARRAY_SCHEMA'],
      | 'heightMultiplier'
      | 'anchorOffsetX'
      | 'anchorOffsetY'
      | 'textureId'
      | 'textureScaleX'
      | 'textureScaleY'
      | 'textureAnchorX'
      | 'textureAnchorY'
      | 'opacity'
      | 'baseRadius'
      | 'selfShadow'
    >
  > {}
export interface FlashComponent extends ComponentFields<(typeof FlashComponent)['ARRAY_SCHEMA']> {}
export interface BulletComponent extends ComponentFields<(typeof BulletComponent)['ARRAY_SCHEMA']> {}

export declare class SharedAtomicPool {
  static maxCount: number;
  static initialized: boolean;
  static freeList: Uint16Array | null;
  static freeListTop: Int32Array | null;
  static poolName: string;
  static initialize(maxCount: number): void;
  static initializeFreeList(
    freeListBuffer: SharedArrayBuffer,
    freeListTopBuffer: SharedArrayBuffer
  ): void;
  static acquireIndex(): number;
  static returnToPool(index: number): void;
  static acquireSpinLock(lockView: Int32Array | null): void;
  static releaseSpinLock(lockView: Int32Array | null): void;
  static getActiveCount(): number;
  static getFreeCount(): number;
  static isExhausted(): boolean;
  static hasCapacity(): boolean;
  static reset(): void;
}

// --- Particles / decorations / bullets ---

export declare const DECAL_STAMPS_BLEND_MODE: Readonly<{ normal: 0; multiply: 1 }>;

/** A particle preset: {@link ParticleEmitter.define}'s id, for {@link ParticleEmitter.emitPreset} (per thread). */
export type ParticlePreset = number & { readonly __particlePreset: true };

/** A preset's config: emit's keys; `x`, `y`, `z`, `toX` and `toY` are counted from the place of each emit. */
export type ParticlePresetConfig = ParticleEmitConfig;

/**
 * The particles a game emits. An emit leaves one row in the memory of a layer, and the GPU works out each particle from it
 * every frame: an emit costs about the same for 1 particle as for 4 000, and nothing runs on the CPU for a particle after
 * it. In exchange nothing reads a particle back: they do not collide, cannot be queried and are not saved. From the page or
 * a logic worker. One number of `rng()` is drawn for each emit's seed (per 4 096 particles).
 */
export declare class ParticleEmitter {
  /**
   * The one-off form: the config is read on every call. A burst fired again and again is a preset ({@link define}). A key
   * an emit does not know throws a TypeError, as in define. Returns how many particles were emitted: 0 when the scene holds none in that layer (`particle.maxParticlesPerThread` is 0, or
   * `layer` is not a particle layer; one warning), or from a thread that cannot emit. An emit of more than the layer's
   * ring holds is cut to it, with a warning.
   */
  static emit(config: ParticleEmitConfig): number;
  /**
   * A preset: a config compiled once, for {@link emitPreset}. Define it at module level: a preset lives as long as its
   * module, in the thread that defined it. The layer and the textures are names, looked up again in each scene. A key an
   * emit does not read throws a TypeError. Its `x`, `y`, `z`, `toX` and `toY` are counted from where each emit is
   * (`x: { min: -5, max: 5 }` is 5 px either side of emitPreset's x).
   */
  static define(config: ParticlePresetConfig): ParticlePreset;
  /**
   * Particles from a preset, with what varies per emit: each argument left undefined keeps the preset's value. It writes
   * what the literal emit of the preset's config with these keys writes, and allocates nothing. Returns how many were
   * emitted. Throws a TypeError for an id define did not return.
   * @param z px of height above the floor, positive up (not for a `flat` preset)
   * @param count rounded; a count range of the preset is drawn each emit
   * @param dirX with dirY: the heading of a preset with `speed` (turned by its `spread`; it takes the place of the preset's
   *   own dirX, dirY or angleXY), and where a `faceDirection` preset's particles face
   */
  static emitPreset(preset: ParticlePreset, x?: number, y?: number, z?: number, count?: number, dirX?: number, dirY?: number): number;
  /**
   * Starts a {@link ParticleEmitChain}: its emit launches every particle at this vz (px of height a second, positive up).
   * A new chain clears what an earlier one left; only the chain's own emit reads it.
   */
  static withVz(vz: number): ParticleEmitChain;
  /** Starts a {@link ParticleEmitChain}: its emit flips every particle so. */
  static withFlip(flipX: boolean, flipY: boolean): ParticleEmitChain;
  /** Starts a {@link ParticleEmitChain}: its emit multiplies every value and range end of its scale (from and to) by `factor`. */
  static withScaleFactor(factor: number): ParticleEmitChain;
  /** Starts a {@link ParticleEmitChain}: its emit multiplies every value and range end of its alpha (from and to) by `factor`. */
  static withAlphaFactor(factor: number): ParticleEmitChain;
  /** Starts a {@link ParticleEmitChain}: its emit multiplies its `speed` (both range ends) by `factor`; not vx, vy or vz. */
  static withSpeedFactor(factor: number): ParticleEmitChain;
  /**
   * Every particle of a layer is gone at once (in the air and resting), whichever thread emitted it: a level
   * restart without a scene reload. An emit after it, on the same thread, is drawn. The decals of particles still in the
   * air go with them; those already on the floor stay. Any thread can call it. Returns false (warned once) when the scene
   * has no such layer of particles.
   * @param layer the layer's name or id; the entities' particles when left out
   */
  static clear(layer?: string | number): boolean;
  /**
   * What a layer holds and has taken, read from shared memory: for a HUD, a check or a test, not for every emit (it makes
   * a few objects). The top-level numbers are the calling thread's ring of the layer; `threads` has every thread's ring,
   * the page's first, then each logic worker's. Null when the scene has no such layer of particles.
   * @param layer the layer's name or id; the entities' particles when left out
   */
  static stats(layer?: string | number): ParticleLayerStats | null;
  /**
   * Preset `preset` emitted from `entity` every frame, with no other call: `rate` particles a second of sim
   * time, at the entity's place moved by the offset (in its frame; `turn: false` for the world's). Ends by itself when
   * the entity despawns. It runs on the thread that called it, and allocates nothing a frame. Returns its handle (above
   * 0), or -1 (warned once) on a thread that cannot emit.
   */
  static follow(entity: number | { index: number }, preset: number, options?: ParticleFollowOptions): number;
  /** The follower emits no more; false when there is none with that handle on this thread. */
  static unfollow(handle: number): boolean;
  /** Another rate for a follower, particles a second (0 holds it); false when there is none. */
  static setFollowRate(handle: number, rate: number): boolean;
}

/** One thread's ring of a particle layer, as {@link ParticleEmitter.stats} reads it. */
export interface ParticleRingStats {
  /** The particles the ring draws at once: maxParticlesPerThread, up to the next power of two (0 on a thread that cannot emit). */
  capacity: number;
  /** The particles it has taken since the scene began: a uint32 count that wraps (a difference of two is `(b - a) >>> 0`). */
  emitted: number;
  /** The emits it has taken since the scene began, the same way. */
  emits: number;
  /** Times its live particles were lost: written over by newer emits, or more in view than `capacity`. It should stay 0. */
  overflows: number;
}

/** {@link ParticleEmitter.stats}: the calling thread's ring, and every thread's. */
export interface ParticleLayerStats extends ParticleRingStats {
  /** Every thread's ring of the layer: the page's first, then each logic worker's. */
  threads: ParticleRingStats[];
}

/**
 * A with* chain: what {@link ParticleEmitter.withVz} and the other with* return. Its with* add to the chain, and its
 * `emitPreset` or `emit` is the one emit the chain's overrides act on, which spends them. Any with* on ParticleEmitter
 * starts a new chain, and an emit made straight from ParticleEmitter (or a follower's) reads none, so a chain whose emit a
 * branch skipped changes no other emit. One object for the thread: a chain allocates nothing.
 */
export interface ParticleEmitChain {
  /** Every particle launched at this vz (px of height a second, positive up), whatever the preset or config says. */
  withVz(vz: number): ParticleEmitChain;
  /** Every particle flipped so. */
  withFlip(flipX: boolean, flipY: boolean): ParticleEmitChain;
  /** Every value and range end of its scale (from and to) times `factor`. */
  withScaleFactor(factor: number): ParticleEmitChain;
  /** Every value and range end of its alpha (from and to) times `factor`. */
  withAlphaFactor(factor: number): ParticleEmitChain;
  /** Its `speed` (both range ends) times `factor`; not vx, vy or vz. */
  withSpeedFactor(factor: number): ParticleEmitChain;
  /** {@link ParticleEmitter.emit} with the chain's overrides. */
  emit(config: ParticleEmitConfig): number;
  /** {@link ParticleEmitter.emitPreset} with the chain's overrides. */
  emitPreset(preset: ParticlePreset, x?: number, y?: number, z?: number, count?: number, dirX?: number, dirY?: number): number;
}

/** Options of ParticleEmitter.follow. */
export interface ParticleFollowOptions {
  /** Particles a second of sim time. Default 60. */
  rate?: number;
  /** Where on the entity, in its frame (x the way it faces). */
  offsetX?: number;
  offsetY?: number;
  /** Px above the entity's z. */
  offsetZ?: number;
  /** The direction of a preset with `speed`, in the entity's frame (-1, 0: out of its back); the preset's when left out. */
  dirX?: number;
  dirY?: number;
  /** false: the offset and direction in the world's frame. Default true. */
  turn?: boolean;
}

export const LIQUIDFUN_FLAGS: Readonly<{
  WATER: 0;
  ZOMBIE: number;
  WALL: number;
  VISCOUS: number;
  TENSILE: number;
  ELASTIC: number;
  POWDER: number;
  SPRING: number;
  BARRIER: number;
  STATIC_PRESSURE: number;
  COLOR_MIXING: number;
  REPULSIVE: number;
  REACTIVE: number;
}>;

export const LIQUIDFUN_GROUP_FLAGS: Readonly<{
  SOLID: number;
  RIGID: number;
  CAN_BE_EMPTY: number;
}>;

export interface LiquidFunHeapPose {
  sab: SharedArrayBuffer;
  countByteOffset: number;
  xByteOffset: number;
  yByteOffset: number;
  vxByteOffset?: number;
  vyByteOffset?: number;
  alphaByteOffset: number;
  weightByteOffset?: number;
  maxCount: number;
}

/** WASM LiquidFun particle physics (not {@link ParticleEmitter}). */
export declare class LiquidFun {
  static bindGroupsSab(sab: SharedArrayBuffer | null): void;
  static bindSabs(opts?: {
    groups?: SharedArrayBuffer | null;
    render?: SharedArrayBuffer | null;
    maxCount?: number;
  }): void;
  static unbindSabs(): void;
  static bindHeapPose(payload: LiquidFunHeapPose | null): void;
  static getParticleCount(): number;
  static getViews(): Record<string, unknown> | null;
  static getGroupViews(): Record<string, unknown> | null;
  static createSystem(opts?: Record<string, unknown>): void;
  static setTuning(tuning: Record<string, unknown>): void;
  static setGroupViscousScale(groupId: number, scale: number): void;
  static joinParticleGroups(groupA: number, groupB: number): void;
  static splitParticleGroup(groupId: number): void;
  /** Force on one particle for the next step; acts in LiquidFun's first sub-step only (dt / subSteps). */
  static applyForce(index: number, fx: number, fy: number): void;
  /** Pull every particle toward (x, y) at `accel` px/s² (on top of gravity) until the next call; 0 turns it off. */
  static setRadialGravity(x: number, y: number, accel: number): void;
  static applyLinearImpulse(index: number, ix: number, iy: number): void;
  static groupApplyForce(groupId: number, fx: number, fy: number): void;
  static groupApplyLinearImpulse(groupId: number, ix: number, iy: number): void;
  /** Total force on particles `[first, last)` (last exclusive), split across the members; first sub-step only, as {@link LiquidFun.applyForce}. */
  static applyForceRange(first: number, last: number, fx: number, fy: number): void;
  /** Linear impulse on particles `[first, last)` (last exclusive). */
  static applyLinearImpulseRange(first: number, last: number, ix: number, iy: number): void;
  /** Write the same user-data bits on particles `[first, last)` (last exclusive, half-open). */
  static setUserDataRange(first: number, last: number, bits: number): void;
  /** Packed RGBA on particles `[first, last)` (last exclusive, half-open). */
  static setColorRange(first: number, last: number, rgba: number): void;
  /** Viscous scale on particles `[first, last)` (last exclusive, half-open); a scale of 0 or less means 1. */
  static setViscousScaleRange(first: number, last: number, scale: number): void;
  static getGroups(): unknown[];
  /** A box (`shape: 'box'`) or circle particle group, queued to the physics worker; nothing comes back (no group id). */
  static emit(options: Record<string, unknown>): void;
  static createParticleBox(options: Record<string, unknown>): void;
  static createParticleCircle(options: Record<string, unknown>): void;
  static destroyGroup(groupId: number, systemId?: number): void;
  static destroySystem(systemId?: number): void;
  static clear(systemId?: number): void;
  /**
   * Sync (logic workers): fills `out` (an Int32Array) with particle indices and returns how many, at most 4096. Physics
   * steps while logic runs: a call that lands mid-step waits for the step to end, up to about one physics step a frame.
   * With many queries a frame or a heavy fluid, use {@link LiquidFun.queryAABBAsync}. The four queries share one slot: on one worker, a sync call made while
   * that worker's own async query is unanswered throws (only that worker could free the slot).
   */
  static queryAABB(x0: number, y0: number, x1: number, y1: number, out: Int32Array): number;
  /** No wait (main thread and logic workers): resolves with the count, `out` filled, when physics answers. */
  static queryAABBAsync(x0: number, y0: number, x1: number, y1: number, out: Int32Array): Promise<number>;
  /** Sync (logic workers): the particles the segment crosses, as {@link LiquidFun.queryAABB}, and waits as it does; no wait: {@link LiquidFun.rayCastAsync}. */
  static rayCast(x1: number, y1: number, x2: number, y2: number, out: Int32Array): number;
  /** No wait (main thread and logic workers): resolves with the count, `out` filled, when physics answers. */
  static rayCastAsync(x1: number, y1: number, x2: number, y2: number, out: Int32Array): Promise<number>;
  /**
   * No wait, nothing allocated (logic workers): the particles in the box (at most 4096) come to entity `entityIndex`'s
   * `onPhysicsQuery(requestId, count, hits)` in `hits.index`, as {@link Box2d.queryAABBNextFrame}'s answer comes.
   */
  static queryAABBNextFrame(entityIndex: number, requestId: number, x0: number, y0: number, x1: number, y1: number): boolean;
  /** As {@link LiquidFun.queryAABBNextFrame}, the particles the segment from (x1, y1) to (x2, y2) crosses. */
  static rayCastNextFrame(entityIndex: number, requestId: number, x1: number, y1: number, x2: number, y2: number): boolean;
  /** Packed user-data bits on one particle. */
  static setUserData(index: number, bits: number): void;
  /** Fire-and-forget: add `add` to the low 8 bits of each of the first `count` indices (clamped at 255). One ring slot; overwrites a pending list not yet drained. False when nothing was queued. */
  static addUserData(indices: ArrayLike<number>, count: number, add: number): boolean;
  /** Fire-and-forget: write the same bits on each of the first `count` indices. One ring slot. False when nothing was queued. */
  static setUserDataList(indices: ArrayLike<number>, count: number, bits: number): boolean;
  /** Packed RGBA (0xAARRGGBB) on one particle. */
  static setColor(index: number, rgba: number): void;
  /** Particle flags ({@link LIQUIDFUN_FLAGS} bits). */
  static setFlags(index: number, bits: number): void;
  static setViscousScale(index: number, scale: number): void;
  /** {@link LIQUIDFUN_GROUP_FLAGS} bits of one group. */
  static setGroupFlags(groupId: number, flags: number): void;
  /** Destroy one particle. */
  static destroyParticle(index: number): void;
  /** Spawn a single particle through the command ring. `color` is 0xAARRGGBB; `tint` is 0xRRGGBB. */
  static createParticle(options?: { x: number; y: number; vx?: number; vy?: number; flags?: number; userData?: number; color?: number; tint?: number }): void;
  /**
   * Pull live members out of a group into a new group; the indices are invalid after. On a logic worker it waits for physics;
   * on the main thread use {@link LiquidFun.extractAsync}. Returns the new group id, or -1.
   */
  static extract(groupId: number, indices: ArrayLike<number>, count: number, opts?: { groupFlags?: number }): number;
  static extractAsync(groupId: number, indices: ArrayLike<number>, count: number, opts?: { groupFlags?: number }): Promise<number>;
}

export declare const DECORATION_Y_SORT_SCALE: number;
export declare const DECORATION_INNER_Z_MIN: number;
export declare const DECORATION_INNER_Z_MAX: number;
export declare const SWAY_OFF: 0;
export declare const SWAY_LOOP: 1;
export declare const SWAY_IMPULSE: 2;
export declare const SWAY_LOOP_SKEW: 3;

/**
 * A decoration (world-owned or attached to an entity) changes through these setters and nothing else: the facade's
 * (`Decoration.get(id).alpha = a`) or the same setter by pool index (`Decoration.setAlpha(id, a)`). Each marks what the
 * renderer must draw again and allocates nothing; the pool's storage is the engine's. To change many decorations every
 * frame, call the statics by pool index: no object is made.
 */
export declare class Decoration {
  index: number;
  constructor(index: number);
  static get(id: number): Decoration;
  /** Spawn one decoration; its pool index, or -1 when the pool is full. */
  static spawn(config: DecorationSpawnConfig): number;
  /** Spawn several (`count`, or one per element of the arrays it is given); how many spawned. */
  static spawnMany(config: DecorationSpawnManyConfig): number;
  /** Despawn by pool index. */
  static despawn(index: number): boolean;
  /**
   * Despawn the first `count` pool indices of `ids` (all by default) in one batch: what that many despawn() calls do,
   * each lock taken once for up to 1 024 of them. Indices that are not live (gone, repeated) are skipped. Returns how
   * many were despawned.
   */
  static despawnMany(ids: ArrayLike<number>, count?: number): number;
  static despawnAll(): void;
  static evictFacade(id: number): void;
  /** World-owned decorations only; fills out with pool indices (a Uint32Array past 65 535 decorations); returns count. */
  static queryCircle(x: number, y: number, radius: number, out: Uint16Array | Uint32Array): number;
  /**
   * The facade's setters by pool id, for code that keeps ids and wants no object per decoration. Each writes an
   * active slot only. An id is a raw slot: no generation is checked, so once its decoration despawns and the pool
   * reuses the slot, the id names the new decoration (a facade kept that long writes nothing).
   */
  static isActive(id: number): boolean;
  /** World-owned only (an attached one is placed by its parent); the spatial hash follows. */
  static setPosition(id: number, x: number, y: number): void;
  static setX(id: number, x: number): void;
  static setY(id: number, y: number): void;
  static setScaleX(id: number, v: number): void;
  static setScaleY(id: number, v: number): void;
  /** Both scales (y = x when omitted). */
  static setScale(id: number, x: number, y?: number): void;
  static setAlpha(id: number, alpha: number): void;
  static setTint(id: number, tint: number): void;
  static setLocalX(id: number, v: number): void;
  static setLocalY(id: number, v: number): void;
  static setLocalPosition(id: number, x: number, y: number): void;
  static setAnchorX(id: number, v: number): void;
  static setAnchorY(id: number, v: number): void;
  static setInnerZ(id: number, z: number): void;
  static setFaceNormal(id: number, x: number, y: number, z: number): void;
  static setFaceHeight(id: number, height: number): void;
  static setTextureId(id: number, textureId: number): void;
  static setOffsetX(id: number, v: number): void;
  static setOffsetY(id: number, v: number): void;
  static setSortOffsetY(id: number, v: number): void;
  static setSkew(id: number, skewX: number, skewY: number): void;
  static setSkewX(id: number, v: number): void;
  static setSkewY(id: number, v: number): void;
  static setSway(id: number, on: boolean): void;
  static setSwayAmplitude(id: number, radians: number): void;
  static setSwayFrequency(id: number, v: number): void;
  static impulseSway(id: number, amplitude: number, frequency: number): void;
  static setRotation(id: number, radians: number): void;
  static setBaseRotation(id: number, radians: number): void;
  static setBaseRotCS(id: number, c: number, s: number): void;
  get active(): boolean;
  /** World x. An attached one's is worked out when read: its parent's, plus the local scaled and turned with it. */
  get x(): number;
  set x(v: number);
  get y(): number;
  set y(v: number);
  /** Move world-owned decoration and update spatial hash. */
  setPosition(x: number, y: number): void;
  get scaleX(): number;
  set scaleX(v: number);
  get scaleY(): number;
  set scaleY(v: number);
  get alpha(): number;
  set alpha(v: number);
  get tint(): number;
  set tint(v: number);
  get localX(): number;
  set localX(v: number);
  get localY(): number;
  set localY(v: number);
  get anchorX(): number;
  set anchorX(v: number);
  get anchorY(): number;
  set anchorY(v: number);
  /** Its order among decorations on the same sort line; for a face also its depth's tie on a shared plane (0 to 7). */
  get innerZ(): number;
  set innerZ(v: number);
  /** Whether it is a flat face (it carries a normal: spawn's faceNormalX… or {@link setFaceNormal}). */
  get isFace(): boolean;
  /**
   * Makes it a flat face looking along (x, y, z) in the floor's space (x along the screen, y towards the camera, z up),
   * lit as a surface; (0, 0, 0) makes it a sprite again. The first face turns the G-buffer on.
   */
  setFaceNormal(x: number, y: number, z: number): void;
  /** Its face's unit normal into `out` (0, 0, 0 when it is no face). */
  getFaceNormal<T extends ArrayLike<number> & { [i: number]: number }>(out?: T): T;
  /** Px above the floor of its face at its position (0 to 1023.875, in eighths). */
  get faceHeight(): number;
  set faceHeight(v: number);
  get textureId(): number;
  set textureId(v: number);
  get offsetX(): number;
  set offsetX(v: number);
  get offsetY(): number;
  set offsetY(v: number);
  /** World px added to the y it sorts at (its own, or its parent's sort line when attached); not where it draws or culls. */
  get sortOffsetY(): number;
  set sortOffsetY(v: number);
  /** Horizontal shear about the anchor, x += skewX·y. A sheared decoration does not turn or sway. */
  get skewX(): number;
  set skewX(v: number);
  /** Vertical shear about the anchor, y += skewY·x. */
  get skewY(): number;
  set skewY(v: number);
  /** Both shears (a shear stops its sway); (0, 0) draws it unturned, and its rotation can be set again. */
  setSkew(skewX: number, skewY: number): void;
  /**
   * Whether it sways: a loop, or an impulse whose half sine has not ended. Turned on again, it sways as it was spawned
   * (turning, or shearing with `swaySkew`).
   */
  get sway(): boolean;
  set sway(v: boolean);
  get swayAmplitude(): number;
  set swayAmplitude(v: number);
  get swayFrequency(): number;
  set swayFrequency(v: number);
  /** One-shot half-sine (0→π) then settle; no-op while it sways (a loop, or an impulse not ended yet). */
  impulseSway(amplitude: number, frequency: number): void;
  /** Radians, never with the sway; an attached one's includes its parent's turn and flip. */
  get rotation(): number;
  set rotation(v: number);
  get baseRotation(): number;
  set baseRotation(v: number);
  /** Its facing as a unit complex (no atan2, cos or sin); not when sheared. */
  setBaseRotCS(c: number, s: number): void;
}

export declare class DecorationSpatial {
  static cellSize: number;
  static invCellSize: number;
  static gridWidth: number;
  static gridHeight: number;
  static totalCells: number;
  static maxDecorations: number;
  static initialize(
    buffers: {
      head: SharedArrayBuffer;
      next: SharedArrayBuffer;
      prev: SharedArrayBuffer;
      cellOf: SharedArrayBuffer;
      lock?: SharedArrayBuffer | null;
    },
    metadata: {
      cellSize: number;
      gridWidth: number;
      gridHeight: number;
      maxDecorations: number;
    },
    fillEmpty?: boolean
  ): void;
  static reset(): void;
  static clear(): void;
  static getCellIndex(x: number, y: number): number;
  static insert(decoIdx: number): void;
  static remove(decoIdx: number): void;
  static move(decoIdx: number, x: number, y: number): void;
  static queryCircle(x: number, y: number, radius: number, out: Uint16Array | Uint32Array): number;
}

export declare class BulletPool extends SharedAtomicPool {
  static poolName: string;
  static get maxBullets(): number;
  static initialize(maxBullets: number): void;
  /** The engine's bullet (every default: the tracer, 1000 ms, 100 ms streak), for spawnPreset. */
  static DEFAULT: number;
  /** A one-off shot from literal keys; a weapon that fires often is a preset (define, spawnPreset). */
  static spawn(config: BulletSpawnConfig): number;
  /** A bullet preset, defined once per thread (at module load); returns its id. An unknown or removed key throws. */
  static define(config: BulletPresetConfig): number;
  /**
   * A bullet from a preset, nothing allocated. `z` is the muzzle's height above the floor (px, positive up); the shooter's
   * entity type is read from `ownerId` (-1: none). Returns the bullet's index or -1 when the pool is full.
   */
  static spawnPreset(preset: number, x: number, y: number, z: number, vx: number, vy: number, ownerId: number): number;
  /** Ends bullet `i` where it is: it hits nothing more, and its streak drains there. */
  static despawn(i: number): void;
  static reset(): void;
}

export declare class Joint extends SharedAtomicPool {
  static readonly INVALID_INDEX: 0xffff;
  static poolName: string;
  static TYPE: { readonly DISTANCE: number; readonly REVOLUTE: number; readonly WELD: number };
  static type: Uint8Array | null;
  static pairs: Uint32Array | null;
  static localAnchorAX: Float32Array | null;
  static localAnchorAY: Float32Array | null;
  static localAnchorBX: Float32Array | null;
  static localAnchorBY: Float32Array | null;
  static active: Uint8Array | null;
  static length: Float32Array | null;
  static enableSpring: Uint8Array | null;
  static hertz: Float32Array | null;
  static dampingRatio: Float32Array | null;
  static enableLimit: Uint8Array | null;
  static lowerAngle: Float32Array | null;
  static upperAngle: Float32Array | null;
  static enableMotor: Uint8Array | null;
  static motorSpeed: Float32Array | null;
  static maxMotorTorque: Float32Array | null;
  static linearHertz: Float32Array | null;
  static angularHertz: Float32Array | null;
  static linearDampingRatio: Float32Array | null;
  static angularDampingRatio: Float32Array | null;
  static activeIndices: Uint16Array | null;
  static activeIndexPositions: Uint16Array | null;
  static activeMeta: Int32Array | null;
  static activeCount: Int32Array | null;
  static activeListLock: Int32Array | null;
  static revision: Uint32Array | null;
  static nextA: Uint16Array | null;
  static nextB: Uint16Array | null;
  static head: Uint16Array | null;
  static bumpRevision(idx: number): void;
  static getBufferSize(maxJoints: number, entityCount?: number): number;
  static initializeArrays(
    buffer: SharedArrayBuffer,
    maxJoints: number,
    entityCount?: number
  ): void;
  static addDistance(opts?: JointDistanceOpts): number;
  static addRevolute(opts?: JointRevoluteOpts): number;
  static addPrismatic(opts?: JointPrismaticOpts): number;
  static addWeld(opts?: JointWeldOpts): number;
  static remove(idx: number): void;
  static getEntities(idx: number): { entityA: number; entityB: number };
  static update(idx: number, props: Record<string, number | boolean>): void;
  static isActive(idx: number): boolean;
  /** Every joint at the entity. Despawn calls it for you, after onDespawned. */
  static removeAllForEntity(entityIdx: number): void;
  static hasBetween(entityA: number, entityB: number): boolean;
  static getJointCount(entityIdx: number): number;
  static getJoint(entityIdx: number, i: number): number;
  static forEachOnEntity(
    entityIdx: number,
    fn: (jointIdx: number, otherEntity: number) => void
  ): void;
  static getDenseActiveCount(): number;
  static getAllActive(): JointActiveEntry[];
  static reset(): void;
}

export declare class Flash extends GameObject {
  static scriptUrl: null;
  static components: Array<typeof LightEmitter | typeof FlashComponent>;
  static maxFlashes: number;
  static initialized: boolean;
  get lightEmitter(): LightEmitter;
  get flashComponent(): FlashComponent;
  static initialize(maxFlashes: number): void;
  static isOnScreen(worldX: number, worldY: number): boolean;
  /** A flash by index (no instance): its entity index, or -1 if not initialized, off-screen or the pool is full. */
  static spawnIndex(config: FlashCreateConfig): number;
  /**
   * A flash preset, compiled once (spawnIndex's keys and defaults): define it at module level. A key a flash does not
   * know throws a TypeError. A preset lives as long as its module, in the thread that defined it.
   */
  static define(config: FlashPresetConfig): FlashPreset;
  /**
   * A flash from a preset, by index, with what varies per spawn: each argument left undefined keeps the preset's value.
   * Nothing allocated. Its entity index, or -1 if not initialized, off-screen or the pool is full.
   * @param z its height above the floor in px (Transform.z)
   * @param direction radians, where a cone points
   */
  static spawnPreset(preset: FlashPreset, x?: number, y?: number, z?: number, direction?: number): number;
  /** The next flash spawned on this thread starts with this reach (px). Chains into the spawn. */
  static withRadius(radius: number): typeof Flash;
  /** The next flash spawned on this thread starts with this halo alpha. Chains into the spawn. */
  static withGlow(glow: number): typeof Flash;
  static onSpawned(i: number, spawnConfig: FlashCreateConfig): void;
  static onDespawned(i: number): void;
  static tickAll(list: ArrayLike<number>, count: number, dtRatio: number): void;
}

// --- Default namespace export ---

export interface WeedEnums {
  ShapeType: typeof ShapeType;
  MAX_POLYGON_VERTICES: typeof MAX_POLYGON_VERTICES;
  Box2dBodyType: typeof Box2dBodyType;
  STATE_CHANNELS: typeof STATE_CHANNELS;
  BLEND_MODES: typeof BLEND_MODES;
  LAYER_DENSITY_SOURCE: typeof LAYER_DENSITY_SOURCE;
  LAYER_COMPUTE_SOURCE: typeof LAYER_COMPUTE_SOURCE;
  LAYER_FEEDER_KIND: typeof LAYER_FEEDER_KIND;
  LAYER_KIND: typeof LAYER_KIND;
  LAYER_SUBSCRIBE_KIND: typeof LAYER_SUBSCRIBE_KIND;
  COMPUTE_FLAG_STATIC: typeof COMPUTE_FLAG_STATIC;
  LAYER_SPLAT_FALLOFF: typeof LAYER_SPLAT_FALLOFF;
  LAYER_SCALE_MODE: typeof LAYER_SCALE_MODE;
  SPRITE_TILE_MODE: typeof SPRITE_TILE_MODE;
  DEFAULT_LAYERS: typeof DEFAULT_LAYERS;
  PARTICLE_EASE: typeof PARTICLE_EASE;
  DECAL_STAMPS_BLEND_MODE: typeof DECAL_STAMPS_BLEND_MODE;
  DEBUG_FLAGS: typeof DEBUG_FLAGS;
}

export interface WeedNamespace extends WeedEnums {
  /** The page's URL parameters (or `loadScene`'s `params`), the same on the main thread and in every worker. */
  readonly params: URLSearchParams;
  mixSeed: typeof import('./utils').mixSeed;
  seededRandom: typeof import('./utils').seededRandom;
  collisionPairKey: typeof import('./utils').collisionPairKey;
  GameEngine: typeof GameEngine;
  Scene: typeof Scene;
  GameObject: typeof GameObject;
  Component: typeof Component;
  FSM: typeof FSM;
  FSMState: typeof FSMState;
  DebugFlags: typeof DebugFlags;
  DebugUI: typeof DebugUI;
  DebugDraw: typeof DebugDraw;
  Mouse: typeof Mouse;
  Gamepad: typeof Gamepad;
  Network: typeof Network;
  Camera: typeof Camera;
  Time: typeof Time;
  Tween: typeof Tween;
  Noise2D: typeof Noise2D;
  Ray: typeof Ray;
  NavGrid: typeof NavGrid;
  Grid: typeof Grid;
  NeighborAggregates: typeof NeighborAggregates;
  Sun: typeof Sun;
  AutoQuality: typeof AutoQuality;
  Layer: typeof Layer;
  TileMap: typeof TileMap;
  Keyboard: typeof Keyboard;
  SpriteSheetRegistry: typeof SpriteSheetRegistry;
  AdobeAnimRegistry: typeof AdobeAnimRegistry;
  BigAtlasInspector: typeof BigAtlasInspector;
  SoundManager: typeof SoundManager;
  SaveGame: typeof SaveGame;
  SaveStore: typeof SaveStore;
  saveGame: typeof saveGame;
  loadGame: typeof loadGame;
  buildSavePayload: typeof buildSavePayload;
  encodeSave: typeof encodeSave;
  decodeSave: typeof decodeSave;
  Transform: typeof Transform;
  RigidBody: typeof RigidBody;
  Collider: typeof Collider;
  SpriteRenderer: typeof SpriteRenderer;
  MeshRenderer: typeof MeshRenderer;
  AdobeAnimComponent: typeof AdobeAnimComponent;
  LpcAnimComponent: typeof LpcAnimComponent;
  LightEmitter: typeof LightEmitter;
  ShadowCaster: typeof ShadowCaster;
  CAST_KIND: typeof CAST_KIND;
  CAST_VIEW: typeof CAST_VIEW;
  DirectionalSprite: typeof DirectionalSprite;
  FACING_FROM: typeof FACING_FROM;
  DIRECTION_NAMES: typeof DIRECTION_NAMES;
  FlashComponent: typeof FlashComponent;
  CameraInOutListener: typeof CameraInOutListener;
  CollisionListener: typeof CollisionListener;
  JointBreakListener: typeof JointBreakListener;
  Grab: typeof Grab;
  PlayerInput: typeof PlayerInput;
  ParticleEmitter: typeof ParticleEmitter;
  LiquidFun: typeof LiquidFun;
  LIQUIDFUN_FLAGS: typeof LIQUIDFUN_FLAGS;
  LIQUIDFUN_GROUP_FLAGS: typeof LIQUIDFUN_GROUP_FLAGS;
  Box2d: typeof Box2d;
  Decal: typeof Decal;
  Query: typeof Query;
  Decoration: typeof Decoration;
  DecorationSpatial: typeof DecorationSpatial;
  SWAY_OFF: 0;
  SWAY_LOOP: 1;
  SWAY_IMPULSE: 2;
  SWAY_LOOP_SKEW: 3;
  DECORATION_Y_SORT_SCALE: number;
  DECORATION_INNER_Z_MIN: number;
  DECORATION_INNER_Z_MAX: number;
  SharedResourceMailbox: typeof SharedResourceMailbox;
  BulletPool: typeof BulletPool;
  BulletComponent: typeof BulletComponent;
  Joint: typeof Joint;
  SharedResource: typeof SharedResource;
  CustomWorker: typeof CustomWorker;
  ColliderFixture: typeof ColliderFixture;
  SharedAtomicPool: typeof SharedAtomicPool;
  Flash: typeof Flash;
  containerRadius: typeof import('./utils').containerRadius;
  distanceSq2D: typeof import('./utils').distanceSq2D;
  getDirectionFromAngle: typeof import('./utils').getDirectionFromAngle;
  getDirectionFromVector: typeof import('./utils').getDirectionFromVector;
  getDirection8FromVector: typeof import('./utils').getDirection8FromVector;
  mixTint: typeof import('./utils').mixTint;
  randomColor: typeof import('./utils').randomColor;
  rng: typeof import('./utils').rng;
  layerMask: typeof import('./utils').layerMask;
  normalizeAngle: typeof import('./utils').normalizeAngle;
  dot2: typeof import('./utils').dot2;
  randomUnitCS: typeof import('./utils').randomUnitCS;
  SPRITE_TILE_MODE: typeof SPRITE_TILE_MODE;
  enums: WeedEnums;
  author: string;
  github: string;
  VERSION: typeof VERSION;
}

/** {@link WeedNamespace.params} as a function. */
export declare function sceneParams(): URLSearchParams;

declare const WEED: Readonly<WeedNamespace>;
export default WEED;

declare global {
  interface Window {
    /** Populated when the UMD/global build assigns `window.WEED`. */
    WEED?: Readonly<WeedNamespace>;
  }
  /**
   * The engine, for scene and entity files that do not import it. Importing the
   * engine on the page defines it; each worker defines its own, without the
   * main-thread-only names (GameEngine, saveGame, …).
   */
  var WEED: Readonly<WeedNamespace>;
}
