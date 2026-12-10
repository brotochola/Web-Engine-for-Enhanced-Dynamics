import WEED from '/src/index.js';
import { num, param } from './checkScene.js';

const { Scene, Camera, GameObject, SpriteRenderer, RigidBody, Collider, LightEmitter, MeshRenderer, LAYER_KIND, Sun, enums } = WEED;

/**
 * N-563: one picture repeated every 128 px over a sprite (left) and over a collider's fill (right), zoomed out
 * (`?zoom=`, 0.83) so the atlas's mip levels are read. Right: the rocks run on from one repeat to the next. Wrong: a
 * line along every repeat's edge, where the GPU took the jump of the wrapped coordinate for a texture seen from afar.
 * `?backend=webgpu`, `?turn=` the view's angle.
 *
 * `?lit=1`: night in an oblique view, a lamp before the pictures, the light at half the canvas with walls on, so the sprite
 * is drawn by the passes that cut it at alpha 0.5 too (pixel depth, the G-buffer, the floor's mark). Wrong: a line along the
 * repeats lit as the floor behind the sprite. With `&empty=1` too (a picture of 128 px among sheets that are mostly empty, so
 * the atlas's smallest levels are nearly clear) the line is there still: the G-buffer's, whose programs are the plain ones.
 */
const LIT = param('lit') === '1';
const PERIOD = 128;
const EMPTY = param('empty') === '1';
/** The picture's side: rocky.jpg's, bg.png's. */
const PICTURE = EMPTY ? 128 : 554;
const HALF_W = 320;
const HALF_H = 300;

class RockSprite extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('rocky');
    this.setTileWorld(PERIOD);
    this.setScale((HALF_W * 2) / PICTURE, (HALF_H * 2) / PICTURE);
  }
}

class RockFill extends GameObject {
  static components = [RigidBody, Collider, MeshRenderer];

  onSpawned() {
    this.rigidBody.static = 1;
    this.meshRenderer.setTexture('rocky');
    this.setTileWorld(PERIOD);
    this.setLayer('rock');
    this.collider.shapeType = enums.ShapeType.Box;
    this.collider.width = HALF_W * 2;
    this.collider.height = HALF_H * 2;
  }
}

class RepeatLamp extends GameObject {
  static components = [LightEmitter];

  onSpawned() {
    Object.assign(this.lightEmitter, { radius: 1400, elevation: 200, brightness: 1.5, color: 0xffffff, castShadows: true });
  }
}

const LIT_CONFIG = {
  enabled: true, baseAmbient: 0, resolution: 0.5, walls: true, shadows: true,
  sun: { enabled: true, startHour: 0, dayCycle: { enabled: false } },
};

export class TextureRepeatScene extends Scene {
  static config = {
    worldWidth: 2000,
    worldHeight: 2000,
    physics: { gravity: { x: 0, y: 0 } },
    renderer: { backend: param('backend') === 'webgpu' ? 'webgpu' : 'webgl' },
    ...(LIT ? { camera: { pitch: 45 } } : {}),
    lighting: LIT ? LIT_CONFIG : { enabled: false },
    layers: { rock: { kind: LAYER_KIND.MESH, zIndex: 2 } },
  };

  static assets = {
    textures: EMPTY
      ? { rocky: '/demos/img/bg.png', sheet1: '/demos/img/civil1.png', sheet2: '/demos/img/civil2.png' }
      : { rocky: '/demos/img/rocky.jpg' },
  };
  static entities = [[RockSprite, 1], [RockFill, 1], [RepeatLamp, 1]];

  create() {
    RockSprite.spawn({ x: 1000 - HALF_W - 20, y: 1000 });
    RockFill.spawn({ x: 1000 + HALF_W + 20, y: 1000 });
    if (LIT) {
      Sun.setTimeOfDay(0);
      RepeatLamp.spawn({ x: 1000, y: 1150 });
    }
    Camera.setZoom(num('zoom', 0.83));
    Camera.rotation = num('turn', 0);
    Camera.centerOn(1000, 1000);
  }
}
