/**
 * Y-sort painter (reinsert): still sprites on a 400-column grid, sorted by Y. A copy of the render-queue stress row
 * with a higher count (the catalog's scene stays at 16k). Physics off: nothing here collides.
 * skipCull keeps every sprite in the queue, so Pixi sees them all.
 *
 * `?sprites=N` (default 300 000): the sprites, every one queued. Rows are 22 px apart, so past about 254 000 they run
 * below the world's 14 000 px, as the default's already do: skipCull culls nothing, and the Y key stays exact to
 * 131 071 px (about 2.4 million sprites). The engine's ceiling is 1 048 575 entities (32-bit ids).
 * `?backend=webgpu|webgl` (default webgl).
 *
 * Primary: preRender STEP_MS (the painter's order) and the renderer's (Pixi draws every row). Load: RENDER_QUEUE_SIZE
 * and VISIBLE_ENTITIES, both the sprites.
 */
import { RenderQueueStressEntity } from './renderQueue/renderQueueStressEntity.js';

const { Scene, Camera } = WEED;

function queryParam(name) {
  const search = globalThis.location && globalThis.location.search;
  if (typeof search !== 'string') return null;
  return new URLSearchParams(search).get(name);
}

/** `?sprites=`: a positive whole number, or the default 300 000. */
function spriteCount() {
  const n = Math.floor(Number(queryParam('sprites')));
  return n > 0 ? n : 300000;
}

export const SPRITES = spriteCount();
const COLS = 400;

export const stressSceneConfig = {
  requested: { sprites: SPRITES },
};

function sortBackend() {
  const q = queryParam('backend');
  return q === 'webgpu' ? q : 'webgl';
}

export class PainterSortStressScene extends Scene {
  static config = {
    worldWidth: 12000,
    worldHeight: 14000,
    entityIdWidth: 32,
    seed: 616161,
    spatial: {
      numberOfSpatialWorkers: 0,
      cellSize: 256,
      maxNeighbors: 0,
      noLimitFPS: false,
    },
    logic: {
      numberOfLogicWorkers: 1,
      noLimitFPS: false,
      staggeredUpdates: true,
    },
    physics: {
      enabled: false,
      subStepCount: 1,
      noLimitFPS: false,
      gravity: { x: 0, y: 0 },
    },
    particle: {
      maxParticlesPerThread: 0,
      decals: false,
    },
    renderer: {
      backend: sortBackend(),
      noLimitFPS: false,
      ySort: true,
      maxVisibleRenderables: SPRITES,
    },
    preRender: {
      noLimitFPS: false,
      skipCull: true,
    },
    lighting: {
      enabled: false,
    },
  };

  static assets = {
    textures: {
      ball: '/demos/img/bola.png',
    },
  };

  static entities = [[RenderQueueStressEntity, SPRITES]];

  create() {
    const palette = [0xffffff, 0xffd166, 0x06d6a0, 0x118ab2, 0xef476f];
    for (let i = 0; i < SPRITES; i++) {
      const col = i % COLS;
      const row = (i / COLS) | 0;
      RenderQueueStressEntity.spawn({
        x: 40 + col * 24,
        y: 40 + row * 22,
        scale: 0.75 + (i % 5) * 0.06,
        tint: palette[i % palette.length],
      });
    }
    Camera.setZoom(0.5);
    Camera.centerOn(this.config.worldWidth * 0.5, this.config.worldHeight * 0.5);
  }
}
