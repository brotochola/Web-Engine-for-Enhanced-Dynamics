
const { Scene, GameObject, SpriteRenderer, ParticleEmitter, Camera, SharedResource, LAYER_KIND, BLEND_MODES, PARTICLE_EASE, rng } = WEED;

// Particles among y-sorted "trees": smoke columns and fire in layers of their own (LAYER_KIND.PARTICLES) and bouncing
// sparks in the entities', seen together. A visual check and a load knob for the renderer (`?columns=`, `?count=`).
//   ?backend=webgl|webgpu   default webgl
//   ?sort=0|1               the GPU layers' sortWithEntities (default 1): trees in front of a column hide it
//   ?columns=<n>            smoke columns started every second (default 6)
//   ?count=<n>              particles per column (default 400)
//   ?look=1                 the smoke layer goes through a look shader (its density pass is GPU particles)
//   ?pack=pixi              Pixi packs the entities itself
//   ?hold=<n>               n columns started at once, alive for the whole run, and none after (columns is ignored):
//                           the same particles stay from frame to frame
//   ?trail=<n>              n movers (at most 1024) that each emit every tick, one particle with a second of life an
//                           emit, on a layer of their own: the emit-per-tick pattern (E-161). With ?sort=1 each particle stands at its own row.
//   ?follow=1               the ?trail= movers start a follower each (ParticleEmitter.follow, 60 a second) instead of
//                           emitting from their tick (DX-GPFOLLOW): the same trail, with no call a tick
//   ?res=<f>                the smoke and fire layers' resolution (E-431: drawn into a target that share of the canvas
//                           with ?sort=0 and no look); left out, the layers' default

function param(name, fallback) {
  try {
    const v = new URLSearchParams(globalThis.location?.search || '').get(name);
    return v == null || v === '' ? fallback : v;
  } catch {
    return fallback;
  }
}

const BACKEND = param('backend', 'webgl') === 'webgpu' ? 'webgpu' : 'webgl';
const SORT = param('sort', '1') !== '0';
const COLUMNS = Math.max(0, parseInt(param('columns', '6'), 10) || 0);
const COUNT = Math.max(1, parseInt(param('count', '400'), 10) || 400);
const LOOK = param('look', '0') === '1';
const PIXI_PACK = param('pack', '') === 'pixi';
const HOLD = Math.max(0, parseInt(param('hold', '0'), 10) || 0);
const MAX_TRAIL = 1024;
const TRAIL = Math.min(MAX_TRAIL, Math.max(0, parseInt(param('trail', '0'), 10) || 0));
const FOLLOW = param('follow', '0') === '1';
const RES = Number(param('res', 'NaN'));
const RES_KEY = RES > 0 ? { resolution: RES } : {};

export const stressSceneConfig = {
  requested: { backend: BACKEND, sort: SORT, columns: COLUMNS, count: COUNT, look: LOOK, pixiPack: PIXI_PACK, hold: HOLD, trail: TRAIL, follow: FOLLOW },
};

/** The page's knobs, for the logic worker (which does not see the page's query string). */
export class GpuStressSettings extends SharedResource {
  static schema = { columns: Float32Array, count: Float32Array, hold: Float32Array, follow: Float32Array };
}

/** A held column's life (ms): longer than any run. */
const HELD_MS = 3.6e6;

const WORLD_W = 1280;
const WORLD_H = 720;

/** A tree: a dark trunk-and-crown block standing on its feet (anchor at the bottom), y-sorted by them. */
export class Tree extends GameObject {
  static components = [SpriteRenderer];

  onSpawned({ x = 0, y = 0, h = 90 } = {}) {
    this.x = x;
    this.y = y;
    this.setSprite('_white');
    this.setAnchor(0.5, 1);
    this.setDisplaySize(26, h);
    this.setTint(0x2d6a34);
  }
}

/** Starts smoke columns and fire on a timer from the logic worker, and throws sparks with them. */
export class Smoker extends GameObject {
  static components = [];

  onSpawned() {
    this.timerMs = 0;
    this.started = 0;
  }

  tick(dtRatio, deltaTime) {
    const count = Math.max(1, GpuStressSettings.count[0] | 0);
    const hold = GpuStressSettings.hold[0];
    if (hold > 0) {
      if (this.started === 0) {
        for (let i = 0; i < hold; i++) this._column(count, HELD_MS);
        this.started = hold;
      }
      return;
    }
    this.timerMs -= deltaTime;
    if (this.timerMs > 0) return;
    const columns = GpuStressSettings.columns[0];
    this.timerMs = columns > 0 ? 1000 / columns : 1e9;
    if (!(columns > 0)) return;
    this.started++;
    const { x, y } = this._column(count, 0);
    ParticleEmitter.emit({
      count: 24,
      x,
      y,
      z: 6,
      angleXY: { min: 0, max: Math.PI * 2 },
      speed: { min: 60, max: 210 },
      vz: { min: 150, max: 300 },
      gravity: 900,
      bounces: { min: 1, max: 2 },
      bounciness: 0.4,
      bounceFriction: 0.6,
      lifespan: 1600,
      fadeOnTheFloor: 300,
      scale: 0.12,
      tint: 0xffd060,
      texture: '_whiteCircle_64x64',
    });
  }

  /** A smoke column and its fire at a random spot; `heldMs` > 0 gives both that life instead of their own. */
  _column(count, heldMs) {
    const x = 160 + rng() * (WORLD_W - 320);
    const y = 220 + rng() * (WORLD_H - 300);
    ParticleEmitter.emit({
      layer: 'smoke',
      count,
      x: { min: x - 10, max: x + 10 },
      y: { min: y - 4, max: y + 4 },
      z: 4,
      vz: { min: 36, max: 108 },
      gravity: -14.4,
      angleXY: { min: 0, max: Math.PI * 2 },
      speed: { min: 3, max: 30 },
      drag: 0.6,
      delay: { min: 0, max: 900 },
      lifespan: heldMs > 0 ? heldMs : { min: 1800, max: 3200 },
      scale: { from: { min: 0.25, max: 0.45 }, to: { min: 0.9, max: 1.5 }, ease: PARTICLE_EASE.QUAD_OUT },
      alpha: { from: 0.55, to: 0, ease: PARTICLE_EASE.QUAD_IN },
      tint: { from: 0x9a9a9a, to: 0x3c3c3c },
      texture: '_whiteCircle_64x64',
    });
    ParticleEmitter.emit({
      layer: 'fire',
      count: Math.max(1, count >> 2),
      x: { min: x - 8, max: x + 8 },
      y,
      z: 2,
      vz: { min: 48, max: 96 },
      gravity: -36,
      angleXY: { min: 0, max: Math.PI * 2 },
      speed: { min: 0, max: 18 },
      lifespan: heldMs > 0 ? heldMs : { min: 300, max: 700 },
      scale: { from: 0.35, to: 0.05, ease: PARTICLE_EASE.CUBIC_IN },
      tint: { from: 0xffe08a, to: 0xff4010 },
      texture: '_whiteCircle_64x64',
    });
    return { x, y };
  }
}

/** A trail mover's call, one object for every call (x and y are set before each). */
const TRAIL_CALL = {
  layer: 'trail',
  flat: true,
  count: 1,
  x: 0,
  y: 0,
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 6, max: 36 },
  lifespan: 1000,
  scale: { from: 0.16, to: 0.04 },
  tint: { from: 0xa0e0ff, to: 0x2050ff },
  texture: '_whiteCircle_64x64',
};

/** The same particle as a preset, for a follower (?follow=1). */
const { layer: _layer, x: _x, y: _y, count: _count, ...TRAIL_LOOK } = TRAIL_CALL;
const TRAIL_PRESET = ParticleEmitter.define({ layer: 'trail', ...TRAIL_LOOK });

/** Circles its own centre and leaves a particle every tick (?trail=), or has a follower leave them (?follow=1). */
export class Trailer extends GameObject {
  static components = [];

  onSpawned({ x = 0, y = 0, phase = 0 } = {}) {
    this.cx = x;
    this.cy = y;
    this.phase = phase;
    this.x = x;
    this.y = y;
    this.follows = GpuStressSettings.follow[0] === 1;
    if (this.follows) ParticleEmitter.follow(this, TRAIL_PRESET, { rate: 60 });
  }

  tick(dtRatio) {
    this.phase += 0.05 * dtRatio;
    const x = this.cx + Math.cos(this.phase) * 40;
    const y = this.cy + Math.sin(this.phase) * 25;
    this.x = x;
    this.y = y;
    if (this.follows) return;
    TRAIL_CALL.x = x;
    TRAIL_CALL.y = y;
    ParticleEmitter.emit(TRAIL_CALL);
  }
}

export class GpuParticlesStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 0x5eed,
    physics: { enabled: false },
    renderer: { backend: BACKEND, ySort: true, noLimitFPS: false },
    ...(PIXI_PACK ? { preRender: { packGpuSprites: 'pixi', sortSprites: 'pixi' } } : {}),
    logic: { numberOfLogicWorkers: 1, noLimitFPS: false },
    particle: { maxParticlesPerThread: 4000 },
    layers: {
      smoke: {
        kind: LAYER_KIND.PARTICLES,
        zIndex: 3.5,
        maxParticlesPerThread: 120000,
        sortWithEntities: SORT,
        ...RES_KEY,
        ...(LOOK ? { shader: { fragment: 'gpuSmokeLook', containerBlend: BLEND_MODES.ADD } } : {}),
      },
      fire: {
        kind: LAYER_KIND.PARTICLES,
        zIndex: 3.6,
        maxParticlesPerThread: 40000,
        blendMode: BLEND_MODES.ADD,
        sortWithEntities: SORT,
        ...RES_KEY,
      },
      trail: {
        kind: LAYER_KIND.PARTICLES,
        zIndex: 3.7,
        maxParticlesPerThread: 120000,
       
        blendMode: BLEND_MODES.ADD,
        sortWithEntities: SORT,
      },
    },
  };

  static assets = LOOK
    ? { shaders: { gpuSmokeLook: `/tests/bench/stressScenes/gpuSmokeLook.${BACKEND === 'webgpu' ? 'wgsl' : 'frag'}` } }
    : {};

  static entities = [
    [Tree, 200],
    [Smoker, 1],
    [Trailer, MAX_TRAIL],
  ];

  static sharedResources = [[GpuStressSettings, GpuStressSettings.schema]];

  create() {
    GpuStressSettings.columns[0] = COLUMNS;
    GpuStressSettings.count[0] = COUNT;
    GpuStressSettings.hold[0] = HOLD;
    GpuStressSettings.follow[0] = FOLLOW ? 1 : 0;
    Camera.centerOn(WORLD_W / 2, WORLD_H / 2);
    Camera.setZoom(1);
  }

  createNewGame() {
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 16; col++) {
        Tree.spawn({ x: 60 + col * 78 + (row % 2) * 39, y: 140 + row * 85, h: 70 + ((row * 16 + col) % 5) * 9 });
      }
    }
    Smoker.spawn();
    for (let i = 0; i < TRAIL; i++) {
      Trailer.spawn({ x: 80 + rng() * (WORLD_W - 160), y: 80 + rng() * (WORLD_H - 160), phase: rng() * 6.283 });
    }
  }
}
