import { mulberry32 } from '../benchMath.js';

const { Scene, Camera, Decoration, GameObject, SpriteRenderer } = WEED;

/**
 * Decorations of very different sizes in one world (E-728): a field of grass and a few huge ones, while the camera goes round in
 * the middle. A decoration is gathered while any part of it can show, so the gather has to know how far each one reaches from
 * its position. The question is what one huge decoration costs the thousands of small ones.
 *
 * `?tufts=` tufts of grass (default 300 000, at most 1 000 000) over a world of Buenos Aires' size.
 * `?huge=` huge decorations (default 1, at most 64; 0: grass alone), `?size=` px wide (default 2 000).
 * `?where=` where they stand: `corner` (default) far from all the camera sees; `rows` as far, beside the rows of grass it looks
 *   at; `view` next to its path, their edge always in the picture.
 * `?attached=1` they hang from an entity there, as a lamp's glow or a tree's crown does.
 * `?grow=1` they breathe, a new size every frame.
 * `?zoom=` (default 1), `?pan=0` a camera that holds still, `?sway=0` grass that does too, `?backend=webgpu` (default webgl).
 *
 * Owner: Pixi (the gather, and the merge of its list into the sprites' stream). Counts: tests/bench/decorationReachCheck.mjs holds
 * what was gathered against what can show.
 */
const QUERY = WEED.params;
const number = (name, fallback, max) => {
  const text = QUERY.get(name);
  const n = text === null || text === '' ? NaN : Number(text);
  return n >= 0 ? Math.min(n, max) : fallback;
};
const TUFTS = Math.floor(number('tufts', 300000, 1000000));
const HUGE = Math.floor(number('huge', 1, 64));
const SIZE = number('size', 2000, 8000);
const WHERE = ['rows', 'view'].includes(QUERY.get('where')) ? QUERY.get('where') : 'corner';
const ATTACHED = QUERY.get('attached') === '1' && HUGE > 0;
const GROWS = QUERY.get('grow') === '1';
const ZOOM = number('zoom', 1, 4) || 1;
const PANS = QUERY.get('pan') !== '0';
const SWAYS = QUERY.get('sway') !== '0';
const BACKEND = QUERY.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';

export const stressSceneConfig = {
  requested: { tufts: TUFTS, huge: HUGE, size: SIZE, where: WHERE, attached: ATTACHED ? 1 : 0, grow: GROWS ? 1 : 0, zoom: ZOOM, backend: BACKEND },
};

const SEED = 0x728;
const WORLD = { w: 18540, h: 8550 };
const CENTER = { x: WORLD.w / 2, y: WORLD.h / 2 };
/** The camera's circle, px, and how much of a turn it goes a frame, radians: some 1 600 px a second. */
const ORBIT = 600;
const ORBIT_STEP = 0.045;
/** Px between huge ones that share a place. */
const APART = 100;
const BALL_PX = 14;
const GRASS = [1, 2, 3, 4, 5, 6, 7, 8];

/** Where the k-th huge one stands. */
function placeOf(k) {
  const column = (k % 8) * APART;
  const row = Math.floor(k / 8) * APART;
  if (WHERE === 'rows') return { x: SIZE / 2 + column, y: CENTER.y + row };
  // The middle 720 px of a 1 920 px view stay in it all the way round the circle.
  if (WHERE === 'view') return { x: CENTER.x - SIZE / 2 - 260 - column, y: CENTER.y + row };
  return { x: SIZE / 2 + column, y: SIZE / 2 + row };
}

/** What a huge one is drawn as: a pale disc around its position. */
const HUGE_LOOK = { texture: 'ball', scaleX: SIZE / BALL_PX, scaleY: SIZE / BALL_PX, anchorX: 0.5, anchorY: 0.5, alpha: 0.25 };

/** The one entity: a post in the corner. With `?attached=1` there is one a huge decoration, which hangs from it. */
class Post extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('ball');
  }
}

/** Predator's tufts, evenly over the world, each swaying as a shear. */
function plantGrass() {
  const rng = mulberry32(SEED);
  for (const kind of GRASS) {
    const count = Math.floor((TUFTS * kind) / GRASS.length) - Math.floor((TUFTS * (kind - 1)) / GRASS.length);
    const x = new Float32Array(count);
    const y = new Float32Array(count);
    const scale = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      x[i] = rng() * WORLD.w;
      y[i] = rng() * WORLD.h;
      scale[i] = 0.8 + rng() * 0.4;
    }
    Decoration.spawnMany({
      count, x, y, scaleX: scale, scaleY: scale, texture: `grass${kind}`, anchorX: 0.5, anchorY: 1,
      sway: SWAYS, swaySkew: SWAYS, swayAmplitude: 0.05 + kind * 0.004, swayFrequency: 0.7 + kind * 0.3,
    });
  }
}

export class DecorationReachStressScene extends Scene {
  static config = {
    worldWidth: WORLD.w,
    worldHeight: WORLD.h,
    seed: SEED,
    spatial: { numberOfSpatialWorkers: 0, cellSize: 1024, maxNeighbors: 0, noLimitFPS: false },
    logic: { numberOfLogicWorkers: 1, noLimitFPS: false },
    physics: { enabled: false, gravity: { x: 0, y: 0 }, noLimitFPS: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: TUFTS + HUGE + 16, maxAttachedDecorationsPerEntity: 1 },
    // Room for all the grass around a huge one's reach: a list cut short would hide what this scene counts.
    renderer: { backend: BACKEND, noLimitFPS: false, ySort: true, maxVisibleRenderables: 131072 },
    // Decorations whole at any zoom.
    preRender: { noLimitFPS: false, startFadingDecorationsAtZoom: 0.02, hideDecorationsAtZoom: 0.01 },
    lighting: { enabled: false },
  };

  static assets = {
    textures: { ball: '/demos/img/bola.png', ...Object.fromEntries(GRASS.map((k) => [`grass${k}`, `/demos/img/g${k}.png`])) },
  };

  static entities = [[Post, Math.max(1, ATTACHED ? HUGE : 0)]];

  create() {
    plantGrass();
    this.huge = [];
    for (let k = 0; k < HUGE; k++) {
      const place = placeOf(k);
      if (ATTACHED) this.huge.push(Decoration.spawn({ ...HUGE_LOOK, parent: Post.spawn(place).index }));
      else this.huge.push(Decoration.spawn({ ...HUGE_LOOK, ...place }));
    }
    if (!ATTACHED) Post.spawn({ x: 0, y: 0 });
    this.turn = 0;
    Camera.setZoom(ZOOM);
    Camera.centerOn(CENTER.x + ORBIT, CENTER.y);
  }

  update() {
    if (PANS) {
      this.turn += ORBIT_STEP;
      Camera.centerOn(CENTER.x + Math.cos(this.turn) * ORBIT, CENTER.y + Math.sin(this.turn) * ORBIT);
    }
    if (GROWS) {
      this.breath = (this.breath ?? 0) + 0.05;
      const scale = (SIZE / BALL_PX) * (1 + 0.25 * Math.sin(this.breath));
      for (const id of this.huge) Decoration.setScale(id, scale);
    }
  }
}
