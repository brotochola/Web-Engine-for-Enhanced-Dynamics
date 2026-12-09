import WEED from '/src/index.js';

const { Scene, GameObject, SpriteRenderer, ParticleEmitter, Camera, LAYER_KIND } = WEED;

/**
 * E-492's picture: CPU particles that hold still among y-sorted sprites, so the keyed frames' particle rows (keyless
 * slots, or E-492's keys by particle index) can be compared byte for byte (compareCaptures.mjs). A grid of flat particles
 * (ParticleEmitter.emitFlat: no gravity, no speed, a life longer than any run), each with its own scale, alpha, tint and
 * texture from its place in the grid, every one emitted on the logic worker's first tick; and a row of posts every few
 * particle rows, so the painter puts particles between sprites. Nothing moves after the first ticks. Pixi packs the
 * entities, so the frames go keyed.
 *
 * `?count=` particles (default 600, a 30-wide grid); `?backend=webgpu`.
 * `?height=<px>`: the grid with height instead (ParticleEmitter.emit, no speed and no gravity: each particle holds still
 * in the air), a third of it at that z, a third at twice it, a third at three times, the sign as the engine under test
 * reads z (an A/B across a change of convention gives each side its own). `?gpu=1`: the grid as heighted GPU particles
 * (ParticleEmitter.emitGpu on a GPU layer that sorts with the entities), at those heights.
 */
const P = WEED.params;
function num(key, fallback) {
  const raw = P?.get(key);
  const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}
const BACKEND = P?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
export const COUNT = Math.max(1, Math.min(4000, num('count', 600) | 0));
const HEIGHT = num('height', 0);
const GPU = P?.get('gpu') === '1';
const W = 800;
const H = 600;
const COLS = 30;
const STEP_X = (W - 80) / COLS;
const ROWS = Math.ceil(COUNT / COLS);
const STEP_Y = (H - 80) / Math.max(1, ROWS);
/** A life no run reaches (ms). */
const FOREVER = 3.6e6;
const TEXTURES = ['_whiteCircle_64x64', '_white'];
const TINTS = [0xffd060, 0x60c0ff, 0xff6080, 0x80ff90, 0xffffff];

export const stressSceneConfig = { requested: { count: COUNT, backend: BACKEND, height: HEIGHT, gpu: GPU } };

/** A dark post standing on its feet, y-sorted among the particles. */
class Post extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('_white');
    this.setAnchor(0.5, 1);
    this.setDisplaySize(10, 40);
    this.setTint(0x3a3028);
  }
}

/** Emits the grid once, on its first tick (the logic worker's). */
class GridEmitter extends GameObject {
  static components = [];

  onSpawned() {
    this.emitted = 0;
  }

  tick() {
    if (this.emitted !== 0) return;
    this.emitted = 1;
    for (let i = 0; i < COUNT; i++) {
      const col = i % COLS;
      const row = (i / COLS) | 0;
      const cfg = {
        count: 1,
        x: 40 + (col + 0.5) * STEP_X,
        y: 40 + (row + 0.5) * STEP_Y,
        speed: 0,
        lifespan: FOREVER,
        scale: 0.08 + 0.04 * (i % 5),
        alpha: 0.4 + 0.15 * (i % 4),
        tint: TINTS[i % TINTS.length],
        texture: TEXTURES[(i >> 2) % TEXTURES.length],
      };
      if (GPU || HEIGHT !== 0) {
        cfg.z = HEIGHT * (1 + (i % 3));
        cfg.vz = 0;
        cfg.gravity = 0;
      }
      if (GPU) ParticleEmitter.emitGpu({ ...cfg, layer: 'gpuGrid', heighted: true });
      else if (HEIGHT !== 0) ParticleEmitter.emit(cfg);
      else ParticleEmitter.emitFlat(cfg);
    }
  }
}

export class ParticleCaptureScene extends Scene {
  static config = {
    worldWidth: W,
    worldHeight: H,
    seed: 0x492,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 64, maxNeighbors: 8, maxEntitiesPerCell: 64 },
    logic: { numberOfLogicWorkers: 1 },
    physics: { subStepCount: 1, gravity: { x: 0, y: 0 } },
    particle: { maxParticles: 4096, decals: false },
    decoration: { maxDecorations: 4 },
    renderer: { backend: BACKEND, ySort: true },
    // Pixi packs the entities, so its frames go keyed (keyedSpritesEnabled), as Predator's.
    preRender: { packGpuSprites: 'pixi', sortSprites: 'pixi' },
    lighting: { enabled: false },
    ...(GPU ? { layers: { gpuGrid: { kind: LAYER_KIND.GPU_PARTICLES, maxParticles: 4096, sortWithEntities: true } } } : {}),
  };

  static entities = [[Post, 64], [GridEmitter, 1]];

  create() {
    for (let k = 0; k < 64; k++) Post.spawn({ x: 40 + (k % 16) * 46 + 23, y: 40 + ((k / 16) | 0) * 140 + 70 });
    GridEmitter.spawn({ x: 0, y: 0 });
    Camera.setZoom(1);
    Camera.centerOn(W / 2, H / 2);
  }
}
