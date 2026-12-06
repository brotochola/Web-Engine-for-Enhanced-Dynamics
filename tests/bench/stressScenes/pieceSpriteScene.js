// DX-ONEPATH decision 2 (the owner's of 2026-12-06): a character's piece drawn as a plain sprite. An .lpc character
// stands still, facing down; beside it its head (the piece part_blown_down_head) set with setSprite(sheet, animation),
// and the same head by its atlas name, setSprite(name). Before decision 2 setSprite refused a piece past bigAtlas's first
// 256 animations (SpriteRenderer's columns were bytes, and no chunk sheet listed a piece); now it stores bigAtlas and the
// piece's index, or, past bigAtlas's first 65 535 animations, the character's own sheet and the piece's index there. The
// console says which ("[bench] pieceSpriteScene: ...", which the bench runner prints). Open
// tests/bench/stressScenes/pieceSprite.html.
//   ?variety=<n>     rati and n - 1 of tests/fixtures/lpc/crowd's characters loaded, as lpcCrowdScene's ?variety= (out of
//                    git: scripts/lpcRandomCharacters.mjs downloads them); the character shown is the last one loaded,
//                    whose pieces are past bigAtlas's first 65 535 animations from about 40 characters. Default 1 (rati)
//   ?piece=<name>    the piece shown (default part_blown_down_head)
//   ?lit=1           a low sun and a warm lamp over a grass floor (lpcCrowdScene's ?lit=1 light), the character and both
//                    heads casting
//   ?zoom=<z>        the camera's zoom (default 4)
//   ?backend=webgpu  the renderer (default WebGL)
import WEED from '/src/index.js';

const { Scene, Camera, Sun, GameObject, LpcAnimComponent, SpriteRenderer, SpriteSheetRegistry, ShadowCaster, LightEmitter, LAYER_KIND } = WEED;

const params = WEED.params;
const VARIETY = Math.min(Math.max(parseInt(params?.get('variety') ?? '', 10) || 1, 1), 81);
/** The characters' asset names, as lpcCrowdScene deals them: rati, then a man and a woman in turn (m01, w01, m02, ...). */
const CHARACTERS = ['rati', ...Array.from({ length: VARIETY - 1 }, (_, k) => `${k % 2 ? 'w' : 'm'}${String((k >> 1) + 1).padStart(2, '0')}`)];
/** The character shown: the last one loaded (its pieces come last in the atlas). */
const SHOWN = CHARACTERS[CHARACTERS.length - 1];
const PIECE = params?.get('piece') || 'part_blown_down_head';
const LIT = params?.get('lit') === '1';
const ZOOM = Number(params?.get('zoom') ?? 4) || 4;
const BACKEND = params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';

/** lpcCrowdScene's `?lit=1` light: the sun's direction (degrees: 0 east, 90 south) and elevation, and its lamps'. */
const SUN_ANGLE = 135;
const SUN_ELEVATION = 28;
const LAMP_ELEVATION = 110;
const LAMP_RADIUS = 200;

const WORLD_W = 1200;
const WORLD_H = 675;
/** Where the character stands (its feet); the two heads stand to its right. */
const STAND_X = WORLD_W / 2 - 30;
const STAND_Y = WORLD_H / 2 + 20;
const HEAD_GAP = 32;

/** The character, held on the first frame of its walk facing down. */
class StillCharacter extends GameObject {
  static components = LIT ? [LpcAnimComponent, ShadowCaster] : [LpcAnimComponent];

  onSpawned() {
    if (LIT) this.shadowCaster.setSprite({ heightScale: 1 });
    this.lpcAnimComponent.setAsset(SHOWN, 'walk', 'down');
    this.lpcAnimComponent.pause();
    LpcAnimComponent.animationStart[this.index] = 0;
  }
}

/** The character's piece as a plain sprite: by (sheet, animation), or with `byName` by its atlas name. */
class PieceSprite extends GameObject {
  static components = LIT ? [SpriteRenderer, ShadowCaster] : [SpriteRenderer];

  onSpawned(spawnConfig = {}) {
    const atlasName = SpriteSheetRegistry.getAnimationData(SHOWN, PIECE)?.prefixedName;
    if (spawnConfig.byName) this.setSprite(atlasName ?? `${SHOWN}_${PIECE}`);
    else this.setSprite(SHOWN, PIECE);
    if (LIT) this.shadowCaster.setSprite({ heightScale: 1 });
    const sheetId = SpriteRenderer.spritesheetId[this.index];
    const global = atlasName !== undefined ? SpriteSheetRegistry.getAnimationData('bigAtlas', atlasName)?.index : undefined;
    console.log(
      `[bench] pieceSpriteScene: ${SHOWN}'s ${PIECE} (bigAtlas animation ${global}, "${atlasName}") by ` +
        `${spawnConfig.byName ? 'its atlas name' : '(sheet, animation)'}: sheet "${SpriteSheetRegistry.getSpritesheetName(sheetId)}" ` +
        `(${sheetId}), state ${SpriteRenderer.animationState[this.index]}`,
    );
  }
}

/** lpcCrowdScene's lamp: warm, casting shadows. */
class Lamp extends GameObject {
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

export class PieceSpriteScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    physics: { gravity: { x: 0, y: 0 } },
    particle: { maxParticles: 0, decals: false },
    renderer: { ySort: true, backend: BACKEND },
    // lpcCrowdScene's: about 0.8 M atlas px a character, so more than about 20 need more than 4096 a side.
    ...(VARIETY > 1 ? { assets: { maxAtlasWidth: 8192, maxAtlasHeight: 8192 } } : {}),
    ...(LIT
      ? {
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
  };

  static assets = {
    LpcCharacters: Object.fromEntries(CHARACTERS.map((name) => [
      name, name === 'rati' ? '/tests/fixtures/lpc/rati.lpc' : `/tests/fixtures/lpc/crowd/${name}.lpc`,
    ])),
    ...(LIT ? { textures: { pasto: '/demos/lightBenchScene/assets/pasto.png' } } : {}),
  };

  static entities = LIT ? [[StillCharacter, 1], [PieceSprite, 2], [Lamp, 1]] : [[StillCharacter, 1], [PieceSprite, 2]];

  create() {
    if (LIT) {
      Sun.angle = SUN_ANGLE;
      Sun.elevation = SUN_ELEVATION;
      // Up and to the left of the character, so its lamp shadows fall the other way from the sun's.
      Lamp.spawn({ x: STAND_X - 70, y: STAND_Y - 50 });
    }
    StillCharacter.spawn({ x: STAND_X, y: STAND_Y });
    PieceSprite.spawn({ x: STAND_X + HEAD_GAP, y: STAND_Y - 20 });
    PieceSprite.spawn({ x: STAND_X + 2 * HEAD_GAP, y: STAND_Y - 20, byName: true });
    // A still camera (a free one eases in from the origin: captures would catch it on its way); set again once zoomed.
    Camera.centerOn(STAND_X + HEAD_GAP, STAND_Y - 20);
    Camera.setZoom(ZOOM);
    Camera.centerOn(STAND_X + HEAD_GAP, STAND_Y - 20);
  }
}
