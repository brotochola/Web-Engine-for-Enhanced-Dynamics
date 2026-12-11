import WEED from '/src/index.js';
import { GROUND_LAYER, ScorchMap, groundAssets, groundLayer, scorchSchema } from '/demos/blastforgeScene/blastGround.js';

const { Scene, GameObject, SpriteRenderer, ParticleEmitter, Camera, SharedResource, LAYER_KIND, BLEND_MODES, PARTICLE_EASE, rng } = WEED;

/**
 * Soft, see-through smoke with a crowd walking in it: smoke columns of GPU particles of little alpha, a thin mist close
 * to the floor and embers, all in layers with sortWithEntities. Whoever walks behind a column is seen through it, who
 * walks in front covers it, and who walks into it has part of it in front and part behind. For the eye (filmScene.mjs).
 *
 * `?columns=` (14) smoke columns, `?smoke=` (70) puffs a second each, `?embers=` (90) embers a second each, `?people=`
 * (120, at most 400), `?mist=` (260) puffs of mist a second, `?zoom=` (2), `?sort=0` (the layers over everybody).
 */
const P = WEED.params;
const num = (key, fallback) => {
  const n = parseFloat(P?.get(key) ?? '');
  return Number.isFinite(n) ? n : fallback;
};
const SORT = P?.get('sort') !== '0';
const ZOOM = num('zoom', 2);
const W = 1600;
const H = 1000;
/** The part of the world the crowd and the smoke are in: what a 1600 x 900 view shows at zoom 2. */
const VIEW_W = 1600 / ZOOM;
const VIEW_H = 900 / ZOOM;
const LEFT = (W - VIEW_W) / 2;
const TOP = (H - VIEW_H) / 2;
const CIVILS = ['civil1', 'civil2', 'civil3', 'civil4', 'civil5', 'civil6', 'civil7'];

/** The page's knobs, for the logic worker. */
export class SmokeCrowdSettings extends SharedResource {
  static schema = { columns: Float32Array, smoke: Float32Array, embers: Float32Array, mist: Float32Array };
}

/** Walks to and fro along its row, across the smoke. */
export class Walker extends GameObject {
  static components = [SpriteRenderer];

  onSpawned({ x = 0, y = 0, kind = 'civil1', speed = 0.5 } = {}) {
    this.x = x;
    this.y = y;
    this.stride = speed;
    this.setSpritesheet(kind);
    this.setAnimation(speed > 0 ? 'walk_right' : 'walk_left');
    this.setAnchor(0.5, 62 / 64);
  }

  tick(dtRatio) {
    this.x += this.stride * dtRatio;
    if (this.x > LEFT + VIEW_W + 30 && this.stride > 0) this.turn('walk_left');
    else if (this.x < LEFT - 30 && this.stride < 0) this.turn('walk_right');
  }

  turn(animation) {
    this.stride = -this.stride;
    this.setAnimation(animation);
  }
}

export class Tree extends GameObject {
  static components = [SpriteRenderer];

  onSpawned({ x = 0, y = 0 } = {}) {
    this.x = x;
    this.y = y;
    this.setSprite('tree');
    this.setAnchor(0.5, 1);
  }
}

/** Keeps the columns, the embers and the mist going, from a logic worker. */
export class Smoker extends GameObject {
  static components = [];

  onSpawned() {
    this.spots = null;
    this.owedMist = 0;
  }

  tick(dtRatio, deltaTime) {
    const count = SmokeCrowdSettings.columns[0] | 0;
    if (!this.spots) {
      this.spots = Array.from({ length: count }, (_, k) => ({
        x: LEFT + VIEW_W * (0.06 + 0.88 * (((k * 0.618034) % 1))),
        y: TOP + VIEW_H * (0.3 + 0.66 * ((k + 0.5) / count)),
        smoke: rng(),
        embers: rng(),
      }));
    }
    const seconds = deltaTime * 0.001;
    for (const spot of this.spots) {
      spot.smoke += SmokeCrowdSettings.smoke[0] * seconds;
      spot.embers += SmokeCrowdSettings.embers[0] * seconds;
      this.puffs(spot, spot.smoke | 0);
      this.embers(spot, spot.embers | 0);
      spot.smoke -= spot.smoke | 0;
      spot.embers -= spot.embers | 0;
    }
    this.owedMist += SmokeCrowdSettings.mist[0] * seconds;
    this.mist(this.owedMist | 0);
    this.owedMist -= this.owedMist | 0;
  }

  /** The column: puffs that start thick and small at the fire, and rise with the wind, wider and thinner. */
  puffs({ x, y }, count) {
    if (count === 0) return;
    ParticleEmitter.emitGpu({
      layer: 'smoke',
      heighted: true,
      count,
      x: { min: x - 9, max: x + 9 },
      y: { min: y - 9, max: y + 9 },
      z: { min: 4, max: 14 },
      vz: { min: 0.55, max: 1.05 },
      gravity: 0,
      angleXY: { min: -25, max: 25 },
      speed: { min: 0.05, max: 0.4 },
      lifespan: { min: 2600, max: 4600 },
      scale: { from: { min: 0.1, max: 0.2 }, to: { min: 0.6, max: 1.15 }, ease: PARTICLE_EASE.QUAD_OUT },
      alpha: { from: 0.5, to: 0, ease: PARTICLE_EASE.QUAD_OUT },
      tint: { from: 0x4a4542, to: 0xd0d0d6 },
      rotation: { min: 0, max: 360 },
      texture: 'smokePuff',
    });
  }

  embers({ x, y }, count) {
    if (count === 0) return;
    ParticleEmitter.emitGpu({
      layer: 'embers',
      heighted: true,
      count,
      x: { min: x - 9, max: x + 9 },
      y: { min: y - 9, max: y + 9 },
      z: { min: 1, max: 5 },
      vz: { min: 0.4, max: 1.9 },
      gravity: 0,
      angleXY: { min: -60, max: 60 },
      speed: { min: 0.02, max: 0.45 },
      lifespan: { min: 500, max: 2400 },
      scale: { from: 0.28, to: 0.12 },
      alpha: 1,
      tint: { from: 0xffe080, to: 0xd03010 },
      texture: '_white',
    });
  }

  /** Thin and close to the floor, over the whole view, drifting with the wind. */
  mist(count) {
    if (count === 0) return;
    ParticleEmitter.emitGpu({
      layer: 'smoke',
      heighted: true,
      count,
      x: { min: LEFT - 80, max: LEFT + VIEW_W },
      y: { min: TOP, max: TOP + VIEW_H + 30 },
      z: { min: 6, max: 16 },
      vz: 0,
      gravity: 0,
      angleXY: { min: -10, max: 10 },
      speed: { min: 0.1, max: 0.5 },
      lifespan: { min: 4000, max: 7000 },
      scale: { min: 0.7, max: 1.3 },
      alpha: { from: 0.13, to: 0 },
      tint: 0xc8d0dc,
      rotation: { min: 0, max: 360 },
      texture: 'smokePuff',
    });
  }
}

export class SmokeCrowdScene extends Scene {
  static config = {
    worldWidth: W,
    worldHeight: H,
    seed: 0x5301,
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { enabled: false },
    particle: { maxParticles: 0, decals: false },
    renderer: { backend: 'webgl', ySort: true, atlasScaleMode: 'linear' },
    lighting: { enabled: false },
    layers: {
      [GROUND_LAYER]: groundLayer({ worldWidth: W, worldHeight: H }),
      smoke: { kind: LAYER_KIND.GPU_PARTICLES, zIndex: 3.5, maxParticles: 131072, sortWithEntities: SORT },
      // Over the smoke and adding their light: a solid ember would cut the smoke behind it out of the cloud.
      embers: { kind: LAYER_KIND.GPU_PARTICLES, zIndex: 3.6, maxParticles: 65536, sortWithEntities: SORT, blendMode: BLEND_MODES.ADD },
    },
  };

  static sharedResources = [
    [SmokeCrowdSettings, SmokeCrowdSettings.schema],
    [ScorchMap, scorchSchema(W, H)],
  ];

  static assets = {
    spritesheets: Object.fromEntries(CIVILS.map((kind) => [kind, { json: '/demos/img/civil1.json', png: `/demos/img/${kind}.png` }])),
    textures: {
      tree: '/demos/blastforgeScene/textures/tree.png',
      smokePuff: '/demos/img/smokePuff.png',
    },
    shaders: { ...groundAssets.shaders },
  };

  static entities = [[Walker, 400], [Tree, 64], [Smoker, 1]];

  create() {
    SmokeCrowdSettings.columns[0] = num('columns', 14);
    SmokeCrowdSettings.smoke[0] = num('smoke', 70);
    SmokeCrowdSettings.embers[0] = num('embers', 90);
    SmokeCrowdSettings.mist[0] = num('mist', 260);
    const people = Math.min(400, num('people', 120));
    for (let k = 0; k < people; k++) {
      const speed = (0.35 + rng() * 0.6) * (k % 2 ? 1 : -1);
      Walker.spawn({ x: LEFT + rng() * VIEW_W, y: TOP + VIEW_H * (0.12 + 0.88 * rng()), kind: CIVILS[k % CIVILS.length], speed });
    }
    for (let k = 0; k < 22; k++) Tree.spawn({ x: LEFT + rng() * VIEW_W, y: TOP + VIEW_H * (0.1 + 0.9 * rng()) });
    Smoker.spawn();
    Camera.setZoom(ZOOM);
    Camera.centerOn(W / 2, H / 2);
  }
}
