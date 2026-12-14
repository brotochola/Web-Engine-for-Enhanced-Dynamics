// DX-GPUANIM phase 6: a still grid of Adobe Animate characters (the demo's willian and blue_character) drawn in keyed
// frames, for captures of the GPU's piece expansion against the CPU path (compareCaptures --vs a revision without it).
// Adobe pieces are turned, stretched and translucent (most of them GENERAL layers, with side rows), and each root here
// takes another scale (mirrored either way, stretched), turn and alpha, so the captures test what the .lpc crowd does
// not. Every clip is held at a frame of its own (gotoAndStop), so two runs draw the same picture whenever captured.
//   ?characters=<n>   the characters (default 120)
//   ?backend=webgpu   the renderer's backend (default webgl)
//   ?keyed=0          Pixi does not pack the sprites (the default packs them: keyed frames, where the GPU expands)
//   ?lit=1            lit and still: a fixed low sun and 4 lamps cast the characters' shadows (each root a ShadowCaster)
//                     over a grass floor; without it the lighting is off, as before
//   ?casterWays=1     with ?lit=1: the characters take, in turn, the ShadowCaster ways a character of layers honours
//                     (N-487, casterWaysKnob.js): the default, sun.clear(), lamps.clear(), opacity 0.4, heightScale 1.8,
//                     baseRadius 10
//   ?zoom=<z>         the camera's zoom (default 1); the world grows with a grid wider than 4000 x 2250, so a timed
//                     run of thousands of characters at a far zoom keeps each one on screen
import { CASTER_WAYS, applyCasterWay } from './casterWaysKnob.js';

const { Scene, Camera, Sun, GameObject, AdobeAnimComponent, ShadowCaster, LightEmitter, LAYER_KIND } = WEED;

const COUNT = Math.min(Math.max(parseInt(WEED.params?.get('characters') ?? '', 10) || 120, 1), 5000);
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
const KEYED = WEED.params?.get('keyed') !== '0';
const LIT = WEED.params?.get('lit') === '1';
const ZOOM = Math.min(Math.max(parseFloat(WEED.params?.get('zoom') ?? '') || 1, 0.02), 4);
const COLS = Math.ceil(Math.sqrt((COUNT * 16) / 9));
const SPACING = 110;
/** The world: 4000 x 2250, or the grid and a margin when it is larger; the grid sits at its centre. */
const WORLD_W = Math.max(4000, COLS * SPACING + 1000);
const WORLD_H = Math.max(2250, Math.ceil(COUNT / COLS) * SPACING + 1000);
/** ?lit=1: the sun's fixed direction (degrees: 0 east, 90 south) and elevation, low so the shadows are long. */
/** The sun, radians: 3π/4 (135°, its shadows down-left), 0.49 above the horizon (28°). */
const SUN_ANGLE = (3 * Math.PI) / 4;
const SUN_ELEVATION = 0.49;
/** ?lit=1: the lamps' height over the floor and reach (px), their places in fractions of the grid's width and height. */
const LAMP_ELEVATION = 160;
const LAMP_RADIUS = 300;
const LAMP_AT = [[0.25, 0.3], [0.75, 0.3], [0.25, 0.75], [0.75, 0.75]];

/** Root scales, turns and alphas the characters cycle through: plain, mirrored in x, in y, both, stretched. */
const SCALES = [[1, 1], [-1, 1], [1, -1], [-1.3, -1.3], [1.6, 0.8], [0.7, 1.4], [-0.9, 1.2]];
const TURNS = [0, 0.35, -0.8, Math.PI, 1.9];
const ALPHAS = [1, 1, 0.55];

/** The anchors that put the feet on the entity's point, where the shadow starts: blue_character's 0,0 is there. */
const FEET = { willian: { anchorX: 0.454, anchorY: 0.941 }, blue_character: {} };

export const stressSceneConfig = {
  requested: { characters: COUNT, backend: BACKEND, keyed: KEYED ? 1 : 0, lit: LIT ? 1 : 0, zoom: ZOOM, casterWays: CASTER_WAYS ? 1 : 0 },
};

/** ?lit=1: a lamp over the grid, warm, casting shadows. */
class GridLamp extends GameObject {
  static components = [LightEmitter];

  onSpawned() {
    const light = this.lightEmitter;
    light.radius = LAMP_RADIUS;
    light.color = 0xffd08a;
    light.brightness = 2;
    light.elevation = LAMP_ELEVATION;
    light.castShadows = 1;
  }
}

/** One held character; `spawnConfig` says its asset, root scale, turn, alpha and the frame it holds (1-based). */
class HeldAdobeCharacter extends GameObject {
  static components = LIT ? [AdobeAnimComponent, ShadowCaster] : [AdobeAnimComponent];

  onSpawned(spawnConfig = {}) {
    // ?lit=1: the root casts its own silhouette (the normal ShadowCaster path), for the sun and for the lamps; with
    // ?casterWays=1 the way its turn in the grid gives it (casterWaysKnob.js).
    if (LIT) {
      this.shadowCaster.setSprite({ heightScale: 1 });
      if (CASTER_WAYS) applyCasterWay(this.shadowCaster, spawnConfig.order ?? 0);
    }
    this.adobeAnimComponent.setAsset(spawnConfig.asset, null, {
      loop: true,
      scaleX: spawnConfig.scaleX,
      scaleY: spawnConfig.scaleY,
      ...FEET[spawnConfig.asset],
      alpha: spawnConfig.alpha,
      tint: 0xffffff,
    });
    this.adobeAnimComponent.rotation = spawnConfig.turn;
    const frames = AdobeAnimComponent.frameCount(this.index);
    if (frames > 0) this.adobeAnimComponent.gotoAndStop(1 + (spawnConfig.frame % frames));
  }
}

export class AdobePieceCaptureScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    physics: { gravity: { x: 0, y: 0 } },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { ySort: true, backend: BACKEND, maxVisibleRenderables: 60000 },
    ...(LIT
      ? {
          // The floor the shadows fall on (the light pass multiplies it).
          layers: { ground: { kind: LAYER_KIND.TILING, texture: 'pasto', tileScale: 1, parallax: 1, zIndex: 0 } },
          lighting: {
            enabled: true,
            baseAmbient: 0.12,
            shadows: true,
            maxLights: 16,
            maxShadowCastingLights: 8,
            maxShadowsPerLight: 64,
            sun: {
              enabled: true, angle: SUN_ANGLE, elevation: SUN_ELEVATION, intensity: 0.45, color: 0xfff4e0,
              shadowAlpha: 0.75, dayCycle: { enabled: false },
            },
          },
        }
      : { lighting: { enabled: false } }),
    ...(KEYED ? { preRender: { packGpuSprites: 'pixi', sortSprites: 'pixi' } } : {}),
  };

  static assets = {
    AdobeAnimateAnimations: {
      blue_character: {
        atlas: '/demos/img/adobe_blue_character/spritemap1.json',
        animation: '/demos/img/adobe_blue_character/Animation.json',
        png: '/demos/img/adobe_blue_character/spritemap1.png',
      },
      willian: {
        atlas: '/demos/fla/willian/willian2/spritemap1.json',
        animation: '/demos/fla/willian/willian2/Animation.json',
        png: '/demos/fla/willian/willian2/spritemap1.png',
      },
    },
    ...(LIT ? { textures: { pasto: '/demos/lightBenchScene/assets/pasto.png' } } : {}),
  };

  static entities = LIT ? [[HeldAdobeCharacter, COUNT], [GridLamp, LAMP_AT.length]] : [[HeldAdobeCharacter, COUNT]];

  create() {
    const rows = Math.ceil(COUNT / COLS);
    const startX = WORLD_W / 2 - ((COLS - 1) * SPACING) / 2;
    const startY = WORLD_H / 2 - ((rows - 1) * SPACING) / 2 + 50;
    for (let i = 0; i < COUNT; i++) {
      const [scaleX, scaleY] = SCALES[i % SCALES.length];
      HeldAdobeCharacter.spawn({
        x: startX + (i % COLS) * SPACING,
        y: startY + Math.floor(i / COLS) * SPACING,
        asset: i % 3 === 2 ? 'blue_character' : 'willian',
        scaleX: scaleX * 0.5,
        scaleY: scaleY * 0.5,
        turn: TURNS[i % TURNS.length],
        alpha: ALPHAS[i % ALPHAS.length],
        frame: (i * 7) % 97,
        order: i,
      });
    }
    if (LIT) {
      Sun.angle = SUN_ANGLE;
      Sun.elevation = SUN_ELEVATION;
      const gridW = (COLS - 1) * SPACING;
      const gridH = (rows - 1) * SPACING;
      for (const [fx, fy] of LAMP_AT) GridLamp.spawn({ x: startX + fx * gridW, y: startY + fy * gridH });
    }
    // A still camera on the grid's centre.
    Camera.centerOn(WORLD_W / 2, WORLD_H / 2);
    Camera.setZoom(ZOOM);
  }
}
