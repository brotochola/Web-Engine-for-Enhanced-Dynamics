import WEED from '/src/index.js';

const { GameObject, SpriteRenderer, ShadowCaster } = WEED;

/** The view the sprites fill (the scene sets the world to it, the camera at zoom 1 on its centre). */
export const VIEW = { w: 1920, h: 1080 };
/** `?pan=1`: the sprites spread over a world three views wide and high, and the camera pans across it, so rows enter and
 * leave the view every frame (keys come and go). */
export const PAN = WEED.params?.get('pan') === '1';
/** Where the sprites live and the movers wrap: the view, or with `?pan=1` three views each way. */
export const WORLD = PAN ? { w: VIEW.w * 3, h: VIEW.h * 3 } : VIEW;
/** `?shadows=1`: every sprite casts into the sun's map (a ShadowCaster each). */
export const SHADOWS = WEED.params?.get('shadows') === '1';

/** A sprite that never changes once spawned: its row is drawn keyed, its statics sent once. */
export class PackStill extends GameObject {
  static components = SHADOWS ? [SpriteRenderer, ShadowCaster] : [SpriteRenderer];

  onSpawned({ x = 0, y = 0, scale = 0.25, z = 0 } = {}) {
    this.setSprite('bunny');
    this.setScale(scale);
    this.x = x;
    this.y = y;
    if (z !== 0) this.spriteRenderer.zIndex = z;
  }
}

/** A sprite that drifts every frame (its pose changes; its statics do not), wrapping at the world's edges. */
export class PackMover extends PackStill {
  tick() {
    const i = this.index;
    let x = WEED.Transform.x[i] + 0.7;
    let y = WEED.Transform.y[i] + 0.3;
    if (x >= WORLD.w) x -= WORLD.w;
    if (y >= WORLD.h) y -= WORLD.h;
    this.x = x;
    this.y = y;
  }
}

/** A sprite whose tint flips every frame: its statics change, so its key is marked and its statics go up again. */
export class PackChurner extends PackStill {
  tick() {
    this.tint = (this.tint & 0xffffff) === 0xffffff ? 0xeeddcc : 0xffffff;
  }
}
