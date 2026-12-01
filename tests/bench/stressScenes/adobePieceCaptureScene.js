// DX-GPUANIM phase 6: a still grid of Adobe Animate characters (the demo's willian and blue_character) drawn in keyed
// frames, for captures of the GPU's piece expansion against the CPU path (compareCaptures --vs a revision without it).
// Adobe pieces are turned, stretched and translucent (most of them GENERAL layers, with side rows), and each root here
// takes another scale (mirrored either way, stretched), turn and alpha, so the captures test what the .lpc crowd does
// not. Every clip is held at a frame of its own (gotoAndStop), so two runs draw the same picture whenever captured.
//   ?characters=<n>   the characters (default 120)
//   ?backend=webgpu   the renderer's backend (default webgl)
//   ?keyed=0          Pixi does not pack the sprites (the default packs them: keyed frames, where the GPU expands)
import WEED from '/src/index.js';

const { Scene, Camera, GameObject, AdobeAnimComponent } = WEED;

const COUNT = Math.min(Math.max(parseInt(WEED.params?.get('characters') ?? '', 10) || 120, 1), 5000);
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
const KEYED = WEED.params?.get('keyed') !== '0';
const COLS = Math.ceil(Math.sqrt((COUNT * 16) / 9));
const SPACING = 110;

/** Root scales, turns and alphas the characters cycle through: plain, mirrored in x, in y, both, stretched. */
const SCALES = [[1, 1], [-1, 1], [1, -1], [-1.3, -1.3], [1.6, 0.8], [0.7, 1.4], [-0.9, 1.2]];
const TURNS = [0, 0.35, -0.8, Math.PI, 1.9];
const ALPHAS = [1, 1, 0.55];

export const stressSceneConfig = { requested: { characters: COUNT, backend: BACKEND, keyed: KEYED ? 1 : 0 } };

/** One held character; `spawnConfig` says its asset, root scale, turn, alpha and the frame it holds (1-based). */
class HeldAdobeCharacter extends GameObject {
  static components = [AdobeAnimComponent];

  onSpawned(spawnConfig = {}) {
    this.adobeAnimComponent.setAsset(spawnConfig.asset, null, {
      loop: true,
      scaleX: spawnConfig.scaleX,
      scaleY: spawnConfig.scaleY,
      anchorX: 0.5,
      anchorY: 1,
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
    worldWidth: 4000,
    worldHeight: 2250,
    physics: { gravity: { x: 0, y: 0 } },
    particle: { maxParticles: 0, decals: false },
    renderer: { ySort: true, backend: BACKEND, maxVisibleRenderables: 60000 },
    lighting: { enabled: false },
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
  };

  static entities = [[HeldAdobeCharacter, COUNT]];

  create() {
    const rows = Math.ceil(COUNT / COLS);
    const startX = 2000 - ((COLS - 1) * SPACING) / 2;
    const startY = 1125 - ((rows - 1) * SPACING) / 2 + 50;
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
      });
    }
    // A still camera on the grid's centre.
    Camera.centerOn(2000, 1125);
    Camera.setZoom(1);
  }
}
