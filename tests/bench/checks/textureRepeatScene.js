import WEED from '/src/index.js';
import { num, param } from './checkScene.js';

const { Scene, Camera, GameObject, SpriteRenderer, RigidBody, Collider, MeshRenderer, LAYER_KIND, enums } = WEED;

/**
 * N-563: one picture repeated every 128 px over a sprite (left) and over a collider's fill (right), zoomed out
 * (`?zoom=`, 0.83) so the atlas's mip levels are read. Right: the rocks run on from one repeat to the next. Wrong: a
 * line along every repeat's edge, where the GPU took the jump of the wrapped coordinate for a texture seen from afar.
 * `?backend=webgpu`, `?turn=` the view's angle.
 */
const PERIOD = 128;
/** rocky.jpg is 554 x 554. */
const ROCKY = 554;
const HALF_W = 320;
const HALF_H = 300;

class RockSprite extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSprite('rocky');
    this.setTileWorld(PERIOD);
    this.setScale((HALF_W * 2) / ROCKY, (HALF_H * 2) / ROCKY);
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

export class TextureRepeatScene extends Scene {
  static config = {
    worldWidth: 2000,
    worldHeight: 2000,
    physics: { gravity: { x: 0, y: 0 } },
    renderer: { backend: param('backend') === 'webgpu' ? 'webgpu' : 'webgl' },
    lighting: { enabled: false },
    layers: { rock: { kind: LAYER_KIND.MESH, zIndex: 2 } },
  };

  static assets = { textures: { rocky: '/demos/img/rocky.jpg' } };
  static entities = [[RockSprite, 1], [RockFill, 1]];

  create() {
    RockSprite.spawn({ x: 1000 - HALF_W - 20, y: 1000 });
    RockFill.spawn({ x: 1000 + HALF_W + 20, y: 1000 });
    Camera.setZoom(num('zoom', 0.83));
    Camera.rotation = num('turn', 0);
    Camera.centerOn(1000, 1000);
  }
}
