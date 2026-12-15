import { mulberry32 } from '../benchMath.js';

const { Scene, Camera, GameObject, SpriteRenderer, Decoration, LpcAnimComponent } = WEED;

/**
 * DX-ONEPATH step 2: sprites on two custom sprite layers beside the entities, for the layers' keyed frames. `world`, a
 * world-space layer the painter y-sorts; `fx`, a layer in queue order that `?rt=1` draws into a target (a look that passes
 * its picture through, at `?res=` of the canvas, default 0.5), as a render-target layer does. Each layer holds `?sprites=`
 * sprites (default 3000), as do the entities; `?decos=` decorations (default 200) sit on `world`.
 *
 * `?move=` (default 0.25) the share of sprites that move each frame (0: still, for captures); `?churn=` (default 0) the share
 * whose tint changes each frame; `?both=` (default 0.1) the share of the entities also on `fx` (one key in two queues);
 * `?hop=` (default 0) the share of the `world` sprites that change layer (world <-> entities) each second; `?zoom=` (default
 * 1), `?turn=` the camera's turn in degrees (default 0), `?backend=webgpu`, `?pack=preRender` (pre-render packs the
 * entities), `?lpc=` (default 0) .lpc characters (demos/img/lpc's w01) on `world` (piece roots on a custom layer; held at a seeded point of
 * their walk when `?move=0`). A revision without a knob ignores its key. Owner workers: pre-render (the layers' emits) and Pixi (their packs).
 *
 * DX-GPUDECO step 0: `?decorations=` (default 0) more decorations on `world`, beside `?decos=`'s (`?decos=0` for exactly
 * N): three in four world-owned, one in four attached to `world`'s sprites (spread evenly, at most 255 a sprite; a
 * sprite that hops between layers carries none). See spawnWorldDecorations and hangDecorations for their mix; with
 * `?move=0` none sways.
 */
function query(key) {
  return WEED.params?.get(key) ?? null;
}

function queryNumber(key, fallback) {
  const raw = query(key);
  const n = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const SPRITES = Math.max(1, Math.floor(queryNumber('sprites', 3000)));
const DECOS = Math.max(0, Math.floor(queryNumber('decos', 200)));
const MOVE = Math.min(1, Math.max(0, queryNumber('move', 0.25)));
const CHURN = Math.min(1, Math.max(0, queryNumber('churn', 0)));
const BOTH = Math.min(1, Math.max(0, queryNumber('both', 0.1)));
const HOP = Math.min(1, Math.max(0, queryNumber('hop', 0)));
const RT = queryNumber('rt', 0) === 1;
const RES = Math.min(1, Math.max(0.125, queryNumber('res', 0.5)));
const ZOOM = queryNumber('zoom', 1);
const TURN = queryNumber('turn', 0) * Math.PI / 180;
const BACKEND = query('backend') === 'webgpu' ? 'webgpu' : 'webgl';
const PACK = query('pack') === 'preRender' ? 'preRender' : 'pixi';
const LPC = Math.max(0, Math.floor(queryNumber('lpc', 0)));
/** At least the most layers a frame of w01 draws (17 for demos/img/lpc's worst): the world layer's room where its roots
 * expand into rows or instances. */
const LPC_LAYERS = 24;
const WORLD_W = 2400;
const WORLD_H = 1400;
const SEED = 0xc1a7;
const TINTS = [0xffffff, 0xffd59a, 0xbfe0ff, 0xff8a8a, 0x9affa8, 0xe0a0ff];
/** `?decorations=`: how many, how many of them hang from `world`'s sprites, and the most one sprite holds. */
const DECORATIONS = Math.max(0, Math.floor(queryNumber('decorations', 0)));
const ATTACHED_DECORATIONS = Math.min(Math.floor(DECORATIONS / 4), SPRITES * 255);
const WORLD_OWNED_DECORATIONS = DECORATIONS - ATTACHED_DECORATIONS;
const ATTACHED_PER_SPRITE = Math.ceil(ATTACHED_DECORATIONS / SPRITES);
/** innerZ around what it sorts with: behind (-1), level (0), in front (2); and world px added to the y it sorts at. */
const INNER_Z_CYCLE = [-1, 0, 2];
const SORT_OFFSET_CYCLE = [0, 12, -8, 25];

export const stressSceneConfig = {
  requested: {
    sprites: SPRITES, decos: DECOS, move: MOVE, churn: CHURN, both: BOTH, hop: HOP, rt: RT, res: RES, zoom: ZOOM,
    turn: queryNumber('turn', 0), backend: BACKEND, pack: PACK, lpc: LPC, decorations: DECORATIONS,
  },
};

/**
 * `?decorations=`: hang `count` decorations on a `world` sprite, in a ring above it, on `world` (the layer it draws on):
 * half sway (one in four of those as a shear), three in four turn with the sprite and the fourth stays upright, innerZ
 * cycles -1, 0, 2 and sortOffsetY 0, 12, -8, 25. In its onSpawned, on a logic worker; they despawn with it.
 */
function hangDecorations(sprite, count) {
  for (let k = 0; k < count; k++) {
    const angle = (k / count) * Math.PI * 2;
    const sways = k % 2 === 0 && MOVE > 0;
    sprite.addDecoration('ball', Math.cos(angle) * 16, Math.sin(angle) * 10 - 10, 0.8, 0.8, INNER_Z_CYCLE[k % 3], {
      layer: 'world',
      tint: TINTS[k % TINTS.length],
      anchorX: 0.5,
      anchorY: 1,
      sortOffsetY: SORT_OFFSET_CYCLE[k % SORT_OFFSET_CYCLE.length],
      inheritParentRotation: k % 4 !== 3,
      sway: sways,
      swaySkew: sways && k % 8 === 6,
      swayAmplitude: 0.04,
      swayFrequency: 0.7 + 0.2 * (k % 3),
    });
  }
}

/**
 * `?decorations=`: the world-owned three in four, on `world`, from a draw of their own (the sprites and characters stand
 * where they stood without the knob): balls of varied size and tint, half of them swaying (one in four of those as a
 * shear), innerZ and sortOffsetY cycling as the attached ones do.
 */
function spawnWorldDecorations() {
  const random = mulberry32(SEED ^ 0xdec);
  for (let i = 0; i < WORLD_OWNED_DECORATIONS; i++) {
    const size = 0.6 + random() * 0.8;
    const sways = i % 2 === 0 && MOVE > 0;
    Decoration.spawn({
      x: random() * WORLD_W,
      y: random() * WORLD_H,
      texture: 'ball',
      layer: 'world',
      tint: TINTS[(random() * TINTS.length) | 0],
      scaleX: size,
      scaleY: size,
      innerZ: INNER_Z_CYCLE[i % 3],
      sortOffsetY: SORT_OFFSET_CYCLE[i % SORT_OFFSET_CYCLE.length],
      sway: sways,
      swaySkew: sways && i % 8 === 6,
      swayAmplitude: 0.04,
      swayFrequency: 0.7 + 0.2 * (i % 3),
    });
  }
}

/** `?lpc=`: a w01 character on `world`, walking in place, or held at its seed's point of the walk (`?move=0`). */
class LayerCharacter extends GameObject {
  static components = [LpcAnimComponent];

  onSpawned(config = {}) {
    this.lpcAnimComponent.setAsset('w01', 'walk', { playbackRate: 1 });
    // config.direction: an LPC_DIRECTIONS index (0 up, 1 left, 2 down, 3 right), (3 - it) quarter turns from east.
    this.lpcAnimComponent.facing = (3 - (config.direction | 0)) * Math.PI * 0.5;
    if (MOVE === 0) {
      this.lpcAnimComponent.pause();
      LpcAnimComponent.animationStart[this.index] = config.units >>> 0;
    }
    this.setLayer('world');
  }
}

/** A sprite on one layer, drifting (when the seeded draw picks it to move) and recoloured (when it churns). */
class LayerSprite extends GameObject {
  static components = [SpriteRenderer];

  /** px a frame it drifts, and its own draws (doubles from the start). */
  driftX = NaN;
  driftY = NaN;
  moves = 0;
  churns = 0;
  hops = 0;
  onWorld = 0;
  seed = 0;

  onSpawned(config = {}) {
    this.setSprite(config.texture || 'box');
    this.setScale(config.scale, config.scale);
    this.setTint(config.tint);
    this.rotation = config.rotation || 0;
    this.driftX = config.driftX;
    this.driftY = config.driftY;
    this.moves = config.moves ? 1 : 0;
    this.churns = config.churns ? 1 : 0;
    this.hops = config.hops ? 1 : 0;
    this.onWorld = config.layer === 'world' ? 1 : 0;
    this.seed = config.seed | 0;
    if (config.layers) this.setLayers(config.layers);
    else if (config.layer) this.setLayer(config.layer);
    if (config.attach > 0 && this.hops === 0) {
      // A parent is a ball at scale 1: its scale reaching its decorations (DX-GPUDECO) then changes nothing in the
      // picture, so the scene draws the same on today's engine and on the new one.
      this.setSprite('ball');
      this.setScale(1, 1);
      hangDecorations(this, config.attach);
    }
  }

  tick(dtRatio) {
    if (this.moves === 1) {
      let x = this.x + this.driftX * dtRatio;
      let y = this.y + this.driftY * dtRatio;
      if (x < 0 || x > WORLD_W) this.driftX = -this.driftX;
      if (y < 0 || y > WORLD_H) this.driftY = -this.driftY;
      this.x = Math.min(WORLD_W, Math.max(0, x));
      this.y = Math.min(WORLD_H, Math.max(0, y));
    }
    this.seed = (Math.imul(this.seed, 1103515245) + 12345) | 0;
    if (this.churns === 1) this.setTint(TINTS[(this.seed >>> 16) % TINTS.length]);
    // About once a second a hopping sprite changes layer: world <-> entities (its key moves between queues).
    if (this.hops === 1 && ((this.seed >>> 8) & 63) === 0) {
      this.onWorld ^= 1;
      this.setLayer(this.onWorld === 1 ? 'world' : 'entities');
    }
  }
}

export class CustomLayerStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: SEED,
    logic: { noLimitFPS: false, numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { enabled: false },
    decoration: {
      maxDecorations: Math.max(1, DECOS + DECORATIONS),
      ...(ATTACHED_DECORATIONS > 0 ? { maxAttachedDecorationsPerEntity: ATTACHED_PER_SPRITE } : {}),
    },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { backend: BACKEND, ySort: true, maxVisibleRenderables: SPRITES * 2 + 64 },
    preRender: { packGpuSprites: PACK, sortSprites: PACK },
    lighting: { enabled: false },
    layers: {
      world: { zIndex: 3.2, ySort: true, maxItems: SPRITES + DECOS + DECORATIONS + LPC * LPC_LAYERS + 64 },
      fx: {
        zIndex: 3.6,
        ySort: false,
        maxItems: SPRITES + Math.ceil(SPRITES * BOTH) + 64,
        ...(RT ? { resolution: RES, shader: { fragment: 'dxPass' } } : {}),
      },
    },
  };

  static assets = {
    textures: { box: '/demos/img/box_100_100.png', ball: '/demos/img/bola.png' },
    ...(LPC > 0 ? { LpcCharacters: { w01: { url: '/demos/img/lpc/w01.lpc' } } } : {}),
    shaders: {
      dxPass: { webgl: '/tests/bench/stressScenes/shaders/dxPass.frag', webgpu: '/tests/bench/stressScenes/shaders/dxPass.wgsl' },
    },
  };

  static entities = LPC > 0 ? [[LayerSprite, SPRITES * 3 + 16], [LayerCharacter, LPC]] : [[LayerSprite, SPRITES * 3 + 16]];

  create() {
    const rng = mulberry32(SEED);
    // `attach`: the decorations a `world` sprite holds (`?decorations=`); the key is left out at 0.
    const spawnOn = (layer, layers, attach = 0) => {
      const angle = rng() * Math.PI * 2;
      const speed = 0.5 + rng() * 1.5;
      LayerSprite.spawn({
        x: rng() * WORLD_W,
        y: rng() * WORLD_H,
        texture: rng() < 0.5 ? 'box' : 'ball',
        scale: 0.12 + rng() * 0.2,
        rotation: rng() * Math.PI * 2,
        tint: TINTS[(rng() * TINTS.length) | 0],
        driftX: Math.cos(angle) * speed,
        driftY: Math.sin(angle) * speed,
        moves: rng() < MOVE,
        churns: rng() < CHURN,
        hops: layer === 'world' && rng() < HOP,
        seed: (rng() * 0x7fffffff) | 0,
        layer,
        layers,
        ...(attach > 0 ? { attach } : {}),
      });
    };
    for (let i = 0; i < SPRITES; i++) spawnOn('entities', rng() < BOTH ? ['entities', 'fx'] : null);
    // `?decorations=`'s attached ones, spread evenly: sprite i holds the difference of two running shares.
    const attachedBefore = (i) => Math.floor((i * ATTACHED_DECORATIONS) / SPRITES);
    for (let i = 0; i < SPRITES; i++) spawnOn('world', null, attachedBefore(i + 1) - attachedBefore(i));
    for (let i = 0; i < SPRITES; i++) spawnOn('fx', null);
    for (let i = 0; i < DECOS; i++) {
      Decoration.spawn({
        x: rng() * WORLD_W,
        y: rng() * WORLD_H,
        texture: 'ball',
        layer: 'world',
        tint: TINTS[(rng() * TINTS.length) | 0],
        scaleX: 0.3,
        scaleY: 0.3,
      });
    }
    if (WORLD_OWNED_DECORATIONS > 0) spawnWorldDecorations();
    for (let i = 0; i < LPC; i++) {
      LayerCharacter.spawn({ x: rng() * WORLD_W, y: rng() * WORLD_H, direction: (rng() * 4) | 0, units: (rng() * 4096) | 0 });
    }
    Camera.setZoom(ZOOM);
    if (TURN !== 0) Camera.setRotation(TURN);
    Camera.centerOn(WORLD_W / 2, WORLD_H / 2);
  }
}
