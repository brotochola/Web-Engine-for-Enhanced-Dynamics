/**
 * Moving Y-sort painter. Not the catalog row.
 * 10% of sprites cross a neighbor every swing. Physics off: nothing here collides.
 * skipCull keeps every sprite in the queue, so Pixi sees them all. ySort uses reinsert.
 *
 * `?sprites=N` (default 300 000): the sprites on a 400-column grid, every one queued and every one ticked (one in ten
 * swings). Rows are 22 px apart, so past about 363 000 they run below the world's 20 000 px: skipCull culls nothing,
 * and the Y key stays exact to 131 071 px (about 2.4 million sprites). The engine's ceiling is 1 048 575 entities
 * (32-bit ids).
 * `?ySort=0|cpu` (default on: reinsert), `?backend=webgpu|webgl` (default webgl).
 *
 * Primary: preRender STEP_MS (the painter's order as sprites cross) and the renderer's (Pixi draws every row); logic0's
 * ticks the swings. Load: RENDER_QUEUE_SIZE and VISIBLE_ENTITIES, both the sprites.
 */

const { Scene, Camera, GameObject, SpriteRenderer } = WEED;

const COLS = 400;
const MOVE_EVERY = 10;
const ROW = 22;
const DRIFT = ROW + 2;

export class PainterMoveEntity extends GameObject {
  static components = [SpriteRenderer];
  static tickInterval = 1;

  onSpawned({ x = 0, y = 0, scale = 0.8, tint = 0xffffff, drift = 0 } = {}) {
    this.x = x;
    this.y = y;
    this._baseY = y;
    this._drift = drift;
    this._phase = (this.index % 17) * 0.4;
    this.rotation = 0;
    this.setSprite('ball');
    this.setScale(scale);
    this.setAnchor(0.5, 0.5);
    this.setTint(tint);
    this.setAlpha(0.9);
  }

  tick(dtRatio) {
    if (this._drift === 0) return;
    this._phase += 0.35 * (dtRatio || 1);
    this.y = this._baseY + Math.sin(this._phase) * this._drift;
  }
}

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

export const stressSceneConfig = {
  requested: { sprites: SPRITES },
};

function painterYSort() {
  const q = queryParam('ySort');
  if (q === 'cpu') return q;
  if (q === '0' || q === 'false') return false;
  return true;
}

function painterBackend() {
  const q = queryParam('backend');
  if (q === 'webgl' || q === 'webgpu') return q;
  return 'webgl';
}

function painterMoveConfig() {
  return {
    worldWidth: 12000,
    worldHeight: 20000,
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
      backend: painterBackend(),
      noLimitFPS: false,
      ySort: painterYSort(),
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
}

function spawn(scene) {
  const palette = [0xffffff, 0xffd166, 0x06d6a0, 0x118ab2, 0xef476f];
  for (let i = 0; i < SPRITES; i++) {
    const col = i % COLS;
    const row = (i / COLS) | 0;
    PainterMoveEntity.spawn({
      x: 40 + col * 24,
      y: 40 + row * ROW,
      scale: 0.75 + (i % 5) * 0.06,
      tint: palette[i % palette.length],
      drift: i % MOVE_EVERY === 0 ? DRIFT : 0,
    });
  }
  Camera.setZoom(0.5);
  Camera.centerOn(scene.config.worldWidth * 0.5, scene.config.worldHeight * 0.5);
}

class PainterMoveBase extends Scene {
  static assets = {
    textures: { ball: '/demos/img/bola.png' },
  };
  static entities = [[PainterMoveEntity, SPRITES]];
  create() {
    spawn(this);
  }
}

export class PainterMoveReinsertScene extends PainterMoveBase {
  static config = painterMoveConfig();
}
