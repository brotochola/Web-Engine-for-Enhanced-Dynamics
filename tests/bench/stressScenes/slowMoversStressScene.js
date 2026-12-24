/**
 * Slow movers among still entities, no physics: what the spatial grid's step costs when many entities change pose every
 * frame and few change cell (at 18 to 52 px/s with cells of 128 px, a point crosses a cell's edge on about 0.6 % of its
 * frames). Movers are a sprite and an inactive Collider with a visualRange (points in the grid, each with a neighbour
 * list); still ones a sprite alone (points without a list).
 *
 * `?movers=<n>` (default 100 000), `?still=<n>` (default 200 000).
 * `?slow=<px/s>`, `?fast=<px/s>` (default 18 and 52): each mover keeps one speed between the two, in a straight line
 * that turns back at the world's edge. 7 680 px/s crosses a cell of 128 px every frame at 60 fps.
 * `?radius=<px>` (default 0): above 0 the movers' colliders are active, circles that cover every cell they touch.
 * `?cell=<px>` (default 128), `?world=<px>` (default 32 768), `?sight=<px>` (default 100: the movers' visualRange).
 * `?order=curve` (default): ids go up along a Z-order curve, so entities near each other are near in memory;
 * `?order=random`: ids strewn over the world.
 * `?spatial=<n>` (default 1): spatial workers.
 * `?static=1`: the still ones' type declares `static isStatic = true` (static scenery); default 0.
 * `?churn=<n>` (default 0): so many still ones die each second, and as many are born at random places.
 *
 * Primary: spatial STEP_MS (REBUILD_MS is the grid's step, with detailed stats). GRID_MOVERS: the share of frames whose
 * grid was rewritten for what changed.
 */
import { Churn, SlowMover, StillThing } from './slowMovers/slowMovers.js';

const { Scene, Camera } = WEED;

const param = (name, fallback, least, most) => {
  const raw = WEED.params?.get(name) ?? null;
  const n = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.min(most, Math.max(least, n)) : fallback;
};

const MOVERS = Math.round(param('movers', 100_000, 0, 1_000_000));
const STILL = Math.round(param('still', 200_000, 0, 1_000_000));
const SLOW = param('slow', 18, 0, 1e6);
const FAST = Math.max(SLOW, param('fast', 52, 0, 1e6));
const RADIUS = param('radius', 0, 0, 1000);
const CELL = param('cell', 128, 8, 4096);
const WORLD = Math.round(param('world', 32_768, 1024, 131_072));
const SIGHT = param('sight', 100, 0, 1000);
const SPATIAL = Math.round(param('spatial', 1, 1, 8));
const CHURN = param('churn', 0, 0, 100_000);
const RANDOM_ORDER = (WEED.params?.get('order') ?? 'curve') === 'random';

export const stressSceneConfig = {
  requested: {
    movers: MOVERS, still: STILL, slow: SLOW, fast: FAST, radius: RADIUS, cell: CELL, world: WORLD, sight: SIGHT,
    spatial: SPATIAL, static: StillThing.isStatic ? 1 : 0, churn: CHURN, order: RANDOM_ORDER ? 'random' : 'curve',
  },
};

/** The bits of a 16-bit number spread to the even places. */
function spread(v) {
  v = (v | (v << 8)) & 0x00ff00ff;
  v = (v | (v << 4)) & 0x0f0f0f0f;
  v = (v | (v << 2)) & 0x33333333;
  return (v | (v << 1)) & 0x55555555;
}

export class SlowMoversStressScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    seed: 0x510e,
    spatial: {
      numberOfSpatialWorkers: SPATIAL,
      cellSize: CELL,
      maxNeighbors: 64,
      maxEntitiesPerCell: 96,
      neighborTickInterval: 10,
      neighborReuseSkin: 0,
      noLimitFPS: false,
    },
    logic: { numberOfLogicWorkers: 1, noLimitFPS: false },
    physics: { enabled: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: 0 },
    renderer: { backend: 'webgl', noLimitFPS: false, maxVisibleRenderables: 20_000, ySort: false },
    lighting: { enabled: false },
  };

  static assets = { textures: { ball: '/demos/img/bola.png' } };

  static entities = [
    [StillThing, STILL + (CHURN > 0 ? 1024 : 0)],
    [SlowMover, MOVERS],
    [Churn, 1],
  ];

  create() {
    this.settle(StillThing, STILL, () => ({}));
    this.settle(SlowMover, MOVERS, () => {
      const a = this.rng() * Math.PI * 2;
      const speed = SLOW + this.rng() * (FAST - SLOW);
      return { vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, sight: SIGHT, radius: RADIUS };
    });
    if (CHURN > 0) Churn.spawn({ rate: CHURN });
    Camera.centerOn(WORLD / 2, WORLD / 2);
    Camera.setZoom(1);
  }

  /** Spawns `count` of a class at random places, in the order ?order= asks for. */
  settle(Class, count, extra) {
    const { rng } = this;
    const places = [];
    for (let k = 0; k < count; k++) {
      const x = rng() * WORLD;
      const y = rng() * WORLD;
      places.push({ x, y, at: (spread((y / 16) | 0) * 2 + spread((x / 16) | 0)) >>> 0 });
    }
    if (!RANDOM_ORDER) places.sort((a, b) => a.at - b.at);
    for (const { x, y } of places) Class.spawn({ x, y, ...extra() });
  }
}
