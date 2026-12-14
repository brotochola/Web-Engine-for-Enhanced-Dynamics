import { BENCH_CAMERA, benchSheets, param, paramBackend, paramNumber } from './light3d/benchSheets.js';

const { Scene, GameObject, SpriteRenderer, ParticleEmitter, Camera } = WEED;

/**
 * N-665's picture: particles among y-sorted entities hide behind what stands in front of their floor place, unshaded or
 * not, lit or not. Four tall blocks (trees) stand on one row; each column puts one still particle behind its block, at
 * the block's middle height (so the block covers it all, and nothing of it should show), and one in front of it, as high
 * (wholly over the block). From the left:
 *   1. unshaded (GPU_FLAG.UNSHADED: the bullets' tracers), solid;
 *   2. lit (shaded), solid;
 *   3. unshaded, soft (alpha 0.4: the soft pass);
 *   4. unshaded, beside an unshaded sprite (a small lamp at the block's foot: the sprites' own unshaded pass runs too, with
 *      `?lamp=1`, the default).
 * By night (`?lit=1`, the default) the light is short of 1 everywhere, so whatever is drawn unshaded shows: an unshaded
 * particle behind a block that its draw does not hide shows over it (N-670: they are drawn on the canvas after the
 * lighting layer, against the canvas's depth). Nothing moves: for side-by-side pictures and compareCaptures.mjs.
 *
 * - `?lit=0`: no lighting (no unshaded pass: the colour pass alone).
 * - `?depth=pixel`: pixel depth (renderer.pixelDepth with a sheet with maps, the light bench's person, and its camera)
 *   instead of the place mark (placeMark.js, Predator's view).
 * - `?ambient=` (default 0.3), `?lamp=0` (no unshaded sprite: no unshaded target, only the particles after the light, as
 *   Predator by day).
 * - `?tracers=1`: unshaded streaks (as BulletPool's tracers) fly along the row behind the blocks and back in front of
 *   them, a few a second: in motion, for the eye, not for byte-for-byte captures.
 * - `?res=` (default 1): lighting.resolution; under 1 with `?depth=pixel` the light is drawn by its edges (DX-LIGHTEDGES,
 *   lightEdges.js), with dual-source blending where the GPU has it (E-575: the light's halves add the unshaded layer).
 * - `?backend=webgpu`.
 */
export const BACKEND = paramBackend();
export const LIT = param('lit') !== '0';
export const PIXEL_DEPTH = param('depth') === 'pixel';
export const AMBIENT = paramNumber('ambient', 0.3);
export const LAMP = param('lamp') !== '0';
export const TRACERS = param('tracers') === '1';
export const RES = paramNumber('res', 1);

export const stressSceneConfig = {
  requested: { backend: BACKEND, lit: LIT ? 1 : 0, depth: PIXEL_DEPTH ? 'pixel' : 'mark', ambient: AMBIENT, lamp: LAMP ? 1 : 0, tracers: TRACERS ? 1 : 0, res: RES },
};

const W = 1280;
const H = 720;
/** The blocks' feet, their size, and the columns' x. */
const FOOT_Y = 560;
const TREE_W = 120;
const TREE_H = 420;
const COLUMN_X = [200, 500, 800, 1100];
/** A particle stands this far behind (north of) a block's foot or in front of it, this high up. */
const GAP = 16;
const HEIGHT_PX = 220;
/** Behind a block on the left of its middle, in front on the right, so both are seen when one leaks. */
const SIDE_PX = 24;

/** A block standing on its foot: a tree's trunk and crown in one. */
class Tree extends GameObject {
  static components = [SpriteRenderer];

  onSpawned({ x = 0, y = 0 } = {}) {
    this.x = x;
    this.y = y;
    this.setSprite('_white');
    this.setAnchor(0.5, 1);
    this.setDisplaySize(TREE_W, TREE_H);
    this.setTint(0x2f7a3a);
  }
}

/** A small unshaded block (a lamp's lit glass), so the sprites' own unshaded pass draws too. */
class Lamp extends GameObject {
  static components = [SpriteRenderer];

  onSpawned({ x = 0, y = 0 } = {}) {
    this.x = x;
    this.y = y;
    this.setSprite('_white');
    this.setAnchor(0.5, 1);
    this.setDisplaySize(20, 30);
    this.setTint(0xfff2a0);
    this.spriteRenderer.unshaded = true;
  }
}

/** Emits the still particles once, and with ?tracers=1 the streaks. */
class Emitter extends GameObject {
  static components = [];

  onSpawned() {
    this.done = false;
    this.timerMs = 0;
    this.flip = false;
  }

  tick(dtRatio, deltaTime) {
    if (!this.done) {
      this.done = true;
      const looks = [
        { unshaded: true, alpha: 1 },
        { unshaded: false, alpha: 1 },
        { unshaded: true, alpha: 0.4 },
        { unshaded: true, alpha: 1 },
      ];
      for (let c = 0; c < COLUMN_X.length; c++) {
        const { unshaded, alpha } = looks[c];
        this._still(COLUMN_X[c] - SIDE_PX, FOOT_Y - GAP, unshaded, alpha);
        this._still(COLUMN_X[c] + SIDE_PX, FOOT_Y + GAP, unshaded, alpha);
      }
    }
    if (!TRACERS) return;
    this.timerMs -= deltaTime;
    if (this.timerMs > 0) return;
    this.timerMs = 250;
    this.flip = !this.flip;
    ParticleEmitter.emit({
      x: this.flip ? 20 : W - 20,
      y: this.flip ? FOOT_Y - GAP : FOOT_Y + GAP,
      z: HEIGHT_PX - 60,
      vx: this.flip ? 720 : -720, // px/s
      gravity: 0,
      lifespan: 2000,
      streakMs: 100,
      texture: '_tracer',
      scale: 2,
      unshaded: true,
    });
  }

  _still(x, y, unshaded, alpha) {
    ParticleEmitter.emit({
      x,
      y,
      z: HEIGHT_PX,
      gravity: 0,
      lifespan: Infinity,
      texture: '_whiteCircle_64x64',
      scale: 0.7,
      alpha,
      tint: 0xffd23a,
      unshaded,
    });
  }
}

export class UnshadedParticleDepthScene extends Scene {
  static config = {
    worldWidth: W,
    worldHeight: H,
    seed: 665,
    spatial: { numberOfSpatialWorkers: 0, cellSize: 512, maxNeighbors: 0 },
    logic: { numberOfLogicWorkers: 1 },
    physics: { enabled: false, gravity: { x: 0, y: 0 } },
    particle: { maxParticlesPerThread: 256, decals: false },
    renderer: {
      backend: BACKEND,
      ySort: true,
      maxVisibleRenderables: 64,
      ...(PIXEL_DEPTH ? { pixelDepth: true } : {}),
    },
    ...(PIXEL_DEPTH ? { camera: { ...BENCH_CAMERA } } : {}),
    lighting: {
      enabled: LIT,
      // spriteRenderer.unshaded needs the sprites' G-buffer words; the unshaded particles need the unshaded pass.
      unshaded: true,
      baseAmbient: AMBIENT,
      maxLights: 4,
      resolution: RES,
      shadows: false,
      sun: { enabled: false },
    },
  };

  static assets = PIXEL_DEPTH ? { spritesheets: benchSheets(['civil7']) } : {};

  static entities = [
    [Tree, COLUMN_X.length],
    [Lamp, 1],
    [Emitter, 1],
  ];

  create() {
    Camera.setZoom(Camera.minZoom);
    Camera.centerOn(W / 2, H / 2);
    for (const x of COLUMN_X) Tree.spawn({ x, y: FOOT_Y });
    if (LAMP) Lamp.spawn({ x: COLUMN_X[3] + 44, y: FOOT_Y + 4 });
    Emitter.spawn({});
  }
}
