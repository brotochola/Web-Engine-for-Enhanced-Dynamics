import WEED from '/src/index.js';
import { ART_FLOOR_SCALE_Y, ART_HEIGHT_SCALE_Y, LIGHT3D_PITCH, farmSheet } from '../../../demos/predatorScene/light3d.js';
import { checkConfig, num, param } from './checkScene.js';

const { Scene, Camera, Sun, Decoration, GameObject, Collider, LightEmitter, SpriteRenderer, ShadowCaster, enums } = WEED;
const { ShapeType } = enums;

/**
 * spriteEdgeLightCheck's still scene: Predator ?light3d=1 at night, in a box. People (Predator's LPC sheets, scaled 0.9 to
 * 1.1 as Predator's are, on a linear atlas with mip levels) stand around a lamp post's light (Predator's TallLight: 110 px
 * up, radius 1414, its shadows to 400 px), most of them north of it, so each stands in front of its own shadow. The
 * oblique camera, pixel depth (the farm's tree sheet is loaded for its maps, as Predator's trees are), self-shadow, and the
 * light pass and the shadow maps at half the canvas: Predator light3d's settings. The floor is white, so a capture with
 * the light at 1 shows each pixel's colour as drawn, and one without the floor (black) how much of it is the sprite's.
 *
 * Knobs: `?albedo=1` (baseAmbient 1: the light multiplies every pixel by 1), `?floor=0` (no floor: the canvas's black),
 * `?nearest=1` (renderer.atlasScaleMode 'nearest'), `?lightRes=` and `?shadowRes=` (0.5), `?zoom=` (2), `?hour=` (22:
 * night; 12 with `?lamp=0`, the sun's shadows by day, as Predator's lamps are off then), `?lamp=0` (no lamp),
 * `?grass=N` (N of Predator's tall grass decorations among the people, still), `?pixelArt=1` (lighting.pixelArt),
 * `?backend=webgpu`.
 */

const ALBEDO = param('albedo') === '1';
const FLOOR = param('floor') !== '0';
const NEAREST = param('nearest') === '1';
const ZOOM = num('zoom', 2);
const HOUR = num('hour', 22);
const LAMP_ON = param('lamp') !== '0';
const GRASS = Math.max(0, Math.floor(num('grass', 0)));

/** Where the lamp stands and where the camera looks (world px). */
export const LAMP = { x: 640, y: 400 };
const VIEW = { x: 640, y: 330 };

/** The people's rows (world y): three north of the lamp (in front of their own shadow), one south of it. */
const ROWS = [250, 300, 350, 470];
const COLUMNS = 11;
const SPACING = 56;
const SHEETS = ['civil1', 'civil2', 'civil3', 'civil4'];

/** A well-mixed number in [0, 1) from an index and a salt (murmur3's finalizer), the same on every thread. */
function hash01(i, salt) {
  let h = (i ^ salt) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** A person standing still, facing the camera, on the first frame of their walk; casts as Predator's do (the default). */
class EdgePerson extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];

  onSpawned({ sheet = 0, scale = 1, x = 0, y = 0 } = {}) {
    this.setSpritesheet(SHEETS[sheet % SHEETS.length]);
    this.setAnimation('walk_down');
    this.setAnimationSpeed(0);
    this.setScale(scale);
    this.spriteRenderer.anchorX = 0.5;
    this.spriteRenderer.anchorY = 0.98;
    this.x = x;
    this.y = y;
  }
}

/** Predator's TallLight's light: 110 px up, radius 1414, a warm colour, its shadows to 400 px. */
class EdgeLamp extends GameObject {
  static components = [Collider, LightEmitter];

  onSpawned() {
    this.collider.shapeType = ShapeType.Circle;
    this.collider.radius = 2;
    Object.assign(this.lightEmitter, {
      radius: 1414, elevation: 110, brightness: 1, color: 0xffd08a, castShadows: true, shadowRange: 400,
    });
  }
}

/** A civilian sheet, as Predator lists it (every sheet shares civil1's frames). */
function civil(n) {
  return { json: '/demos/img/civil1.json', png: `/demos/img/civil${n}.png` };
}

const config = checkConfig({
  renderer: { pixelDepth: true, ...(NEAREST ? { atlasScaleMode: 'nearest' } : {}) },
  lighting: {
    baseAmbient: ALBEDO ? 1 : 0,
    shadowsEnabled: true,
    resolution: num('lightRes', 0.5),
    shadowResolution: num('shadowRes', 0.5),
    selfShadow: true,
    // ?pixelArt=1: lighting.pixelArt (each world pixel lit whole, the shadow maps read with one tap).
    pixelArt: param('pixelArt') === '1',
    maxShadowCastingLights: 4,
    sun: {
      enabled: true,
      angle: 180,
      elevation: 45,
      intensity: 1,
      color: 0xffffff,
      shadowAlpha: 0.6,
      startHour: HOUR,
      dayCycle: { enabled: false },
    },
  },
});
config.camera = { pitch: LIGHT3D_PITCH, floorScaleY: ART_FLOOR_SCALE_Y, heightScaleY: ART_HEIGHT_SCALE_Y };
if (!FLOOR) delete config.layers.ground;
if (GRASS > 0) config.decoration = { maxDecorations: GRASS };

export class SpriteEdgeLightScene extends Scene {
  static config = config;

  static assets = {
    spritesheets: {
      civil1: civil(1), civil2: civil(2), civil3: civil(3), civil4: civil(4),
      // Not drawn: its height and normal maps give the atlas its maps page, which turns pixel depth on (Predator's trees).
      arboles: farmSheet('arboles'),
    },
    // Predator's tall grass, for ?grass=N.
    textures: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`grass${n}`, `/demos/img/g${n}.png`])),
  };

  static entities = [[EdgePerson, ROWS.length * COLUMNS], [EdgeLamp, 1]];

  create() {
    Sun.setTimeOfDay(HOUR);
    let i = 0;
    for (const rowY of ROWS) {
      for (let c = 0; c < COLUMNS; c++) {
        const x = LAMP.x + (c - (COLUMNS - 1) / 2) * SPACING + (hash01(i, 0x9e37) - 0.5) * 16;
        const y = rowY + (hash01(i, 0x85eb) - 0.5) * 12;
        EdgePerson.spawn({ sheet: i, scale: 0.9 + hash01(i, 0xc2b2) * 0.2, x, y });
        i++;
      }
    }
    if (LAMP_ON) EdgeLamp.spawn({ x: LAMP.x, y: LAMP.y });
    // ?grass=N: Predator light3d's tall grass (its textures at their size, scale 0.8 to 1.2, alpha 0.7 to 1, standing on
    // its foot) among the people, still (no sway), so the captures stay byte for byte.
    for (let g = 0; g < GRASS; g++) {
      Decoration.spawn({
        x: LAMP.x + (hash01(g, 0x51a7) - 0.5) * COLUMNS * SPACING,
        y: ROWS[0] - 30 + hash01(g, 0x7f4a) * (ROWS[ROWS.length - 1] - ROWS[0] + 60),
        texture: `grass${1 + Math.floor(hash01(g, 0x2c1b) * 8)}`,
        scaleX: 0.8 + hash01(g, 0x6d2e) * 0.4,
        scaleY: 0.8 + hash01(g, 0x6d2e) * 0.4,
        alpha: 0.7 + hash01(g, 0x3b9f) * 0.3,
        anchorX: 0.5,
        anchorY: 1.0,
      });
    }
    Camera.setZoom(ZOOM);
    Camera.centerOn(VIEW.x, VIEW.y);
  }
}
