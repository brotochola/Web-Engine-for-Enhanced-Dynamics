import { AdobeAnimateCharacter } from './gameObjects/adobeAnimateCharacter.js';

import WEED from '/src/index.js';
const { Scene, Camera, AdobeAnimComponent } = WEED;

// `?adobeTablesMB=<n>` sizes the Adobe tables' region (preRender.adobeTablesMB, default 4): with physics on, the
// region is part of the block reserved in Box2D's heap before the world, so its size moves the world's arrays
// (REVIEW_PLAN N-74).
function queryTablesMB() {
  try {
    const n = parseInt(new URLSearchParams(globalThis.location?.search || '').get('adobeTablesMB'), 10);
    return n >= 0 ? n : undefined;
  } catch {
    return undefined;
  }
}
const TABLES_MB = queryTablesMB();

// `?adobeCharacters=<n>`: the characters spawned, the bench's load knob. The default, 20 000, is the count the scene
// drew until 2026-11-01, when create() also spawned 10 000 twice (N-101).
const CHARACTERS = (() => {
  try {
    const n = parseInt(new URLSearchParams(globalThis.location?.search || '').get('adobeCharacters'), 10);
    return n > 0 ? Math.min(n, 100000) : 20000;
  } catch {
    return 20000;
  }
})();

// `?keyed=1`: Pixi packs and sorts the sprites (preRender.packGpuSprites / sortSprites 'pixi'), so the frames go keyed, as in the
// lpcCrowdScene stress scene. Off by default: pre-render packs and sorts on the CPU.
const KEYED = WEED.params?.get('keyed') === '1';

export const stressSceneConfig = {
  requested: { adobeCharacters: CHARACTERS, keyed: KEYED ? 1 : 0 },
};

export class AdobeAnimateScene extends Scene {
  static config = {
    worldWidth: 20600,
    worldHeight: 15000,
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 128,
      maxNeighbors: 64,
      noLimitFPS: false,
    },
    logic: {
      noLimitFPS: false,
    },
    physics: {
      noLimitFPS: false,
      gravity: { x: 0, y: 0 },
      sleeping: false,
      commandRingCapacity: 65535
    },
    particle: {
      noLimitFPS: false,
      maxParticles: 0,
      decals: false,
    },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
      ySort: true,
      maxVisibleRenderables: 350000,
    },
    lighting: {
      enabled: false,
    },
    preRender: {
      ...(KEYED ? { packGpuSprites: 'pixi', sortSprites: 'pixi' } : {}),
      ...(TABLES_MB === undefined ? {} : { adobeTablesMB: TABLES_MB }),
    }
  };

  static assets = {
    AdobeAnimateAnimations: {
      blue_character: {
        atlas: '/demos/img/adobe_blue_character/spritemap1.json',
        animation: '/demos/img/adobe_blue_character/Animation.json',
        png: '/demos/img/adobe_blue_character/spritemap1.png',
      },
      willian: {
        atlas: '/demos/fla/willian/willian2/spritemap1.json?df=2',
        animation: '/demos/fla/willian/willian2/Animation.json?dfdfd=55',
        png: '/demos/fla/willian/willian2/spritemap1.png?fdfdf=55',
      },
    },
  };

  static entities = [[AdobeAnimateCharacter, CHARACTERS]];

  constructor(game) {
    super(game);
    this._lastClipKey = '';
  }

  create() {
    const cx = this.config.worldWidth * 0.5;
    const cy = this.config.worldHeight * 0.5;
    Camera.setFree(true, { panSpeed: 18, zoomSensitivity: 0.001, smoothing: 0.18 });
    Camera.setFreeTarget(cx, cy);
    Camera.centerOn(cx, cy);
    Camera.setZoom(1.4);
    // No createNewGame() here: the engine calls it after create() for a new game. Calling it here too spawned every
    // character twice, in pairs on the same spot that pushed each other apart every frame (N-101).
  }

  createNewGame() {
    const cx = this.config.worldWidth * 0.5;
    const cy = this.config.worldHeight * 0.5;
    const totalCharacters = CHARACTERS;
    const gridCols = Math.round(Math.sqrt(totalCharacters));
    const spacingX = 50;
    const spacingY = 50;
    const startX = cx;
    const startY = cy;

    for (let i = 0; i < totalCharacters; i++) {
      const col = i % gridCols;
      const row = Math.floor(i / gridCols);
      AdobeAnimateCharacter.spawn({
        x: startX + col * spacingX,
        y: startY + row * spacingY,
        playbackRate: 1 + i * 0.001,
        scaleX: 0.25,
        scaleY: 0.25,
      });
    }
  }

  update() {
    // if (kb.j) this.setAllCharactersClip('idle', 'one');
    // if (kb.two) this.setAllCharactersClip('running', 'two');
    // if (kb.three) this.setAllCharactersClip('jumping', 'three');
  }

  setAllCharactersClip(clipName, keyId) {
    if (this._lastClipKey === keyId) return;
    this._lastClipKey = keyId;

    // Every live character by index: the page makes an entity's instance only when asked for it, so its table does not
    // list them all.
    for (const i of AdobeAnimateCharacter.getAllActive()) AdobeAnimComponent.play(i, clipName, true);
  }
}
